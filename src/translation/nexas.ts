import {shortOriginalHash, type VnTranslationEntry, type VnTranslationFile} from "./schema.js";
import {detectProtectedTags, isPureSymbolOrNumber} from "./tokens.js";
import {parseNexasPac, type NexasPacReadOptions} from "./nexas-pac.js";

export type NexasScriptEncoding = "auto" | "cp932" | "gbk" | "big5" | "utf8";

export type NexasCode = {
  op: number;
  val: number;
};

export type NexasUserFunction = {
  id: number;
  codes: NexasCode[];
  strings: Uint8Array[];
};

export type ParsedNexasScript = {
  format: "pc" | "majikoi_s" | "legacy";
  hasHeader: boolean;
  codes: NexasCode[];
  strings: Uint8Array[];
  userFunctions: NexasUserFunction[];
};

export type NexasBuiltinIds = {
  messageId: number;
  appendId: number;
  choiceId: number | null;
  messageWrapperId?: number | null;
};

const OP_LOAD_IMM = 0;
const OP_PUSH_ARG = 5;
const OP_CALL = 7;
const OP_FUNC_START = 25;
const OP_RETURN = 26;
const OP_LINE_NO = 29;

const utf8Fatal = new TextDecoder("utf-8", {fatal: true});
const utf8Loose = new TextDecoder("utf-8");
const sjisDecoder = new TextDecoder("shift_jis");
const gbkDecoder = new TextDecoder("gbk");
const big5Decoder = new TextDecoder("big5");
const nonWhitespacePattern = /\S/u;
const identifierLikePattern = /^[A-Za-z0-9_]+_[A-Za-z0-9_]*$/u;
const assetLikePattern = /^[A-Za-z0-9_./\\-]+\.(?:png|bmp|grp|jpg|jpeg|ogg|wav|mp3|mpg|mpeg|dat|bin|pac|spm|fnt|ttf|otf|txt|ini|exe|dll|nmv)$/iu;

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0;
}

function readCodes(bytes: Uint8Array, offset: number, count: number): NexasCode[] {
  const out: NexasCode[] = new Array(count);
  let pos = offset;
  for (let i = 0; i < count; i++, pos += 8) {
    out[i] = {op: readU32LE(bytes, pos), val: readU32LE(bytes, pos + 4)};
  }
  return out;
}

function readNulStrings(bytes: Uint8Array, start: number, count: number): {strings: Uint8Array[]; nextPos: number} | null {
  if (count > bytes.length - start) {return null;}
  const strings: Uint8Array[] = [];
  let pos = start;
  for (let i = 0; i < count; i++) {
    const nul = bytes.indexOf(0, pos);
    if (nul < 0) {return null;}
    strings.push(bytes.subarray(pos, nul));
    pos = nul + 1;
  }
  return {strings, nextPos: pos};
}

function skipNulStrings(bytes: Uint8Array, start: number, count: number): number {
  if (count > bytes.length - start) {return -1;}
  let pos = start;
  for (let i = 0; i < count; i++) {
    const nul = bytes.indexOf(0, pos);
    if (nul < 0) {return -1;}
    pos = nul + 1;
  }
  return pos;
}

function hasValidStringRefs(codes: readonly NexasCode[], strCount: number, requireAny: boolean): boolean {
  let refs = 0;
  for (let i = 0; i + 1 < codes.length; i++) {
    if (codes[i]!.op === OP_LOAD_IMM && codes[i + 1]!.op === OP_PUSH_ARG && codes[i + 1]!.val === 1) {
      if (codes[i]!.val >= strCount) {return false;}
      refs++;
    }
  }
  return !requireAny || strCount === 0 || refs > 0;
}

function tryMajikoiSTail(bytes: Uint8Array, pos: number, intVarCount: number): number {
  let p = skipNulStrings(bytes, pos, intVarCount);
  if (p < 0 || p + 4 > bytes.length) {return -1;}
  const strVarCount = readU32LE(bytes, p);
  p = skipNulStrings(bytes, p + 4, strVarCount);
  if (p < 0 || p + 4 > bytes.length) {return -1;}
  const fnCount = readU32LE(bytes, p);
  p += 4;
  if (fnCount > Math.floor((bytes.length - p) / 68)) {return -1;}
  const end = p + fnCount * 68;
  if (end !== bytes.length && (end + 4 > bytes.length || readU32LE(bytes, end) > 0x7fff)) {return -1;}
  return end;
}

function resolveMajikoiSTailEnd(bytes: Uint8Array, pos: number, mayBeCut: boolean): number {
  if (pos === bytes.length) {return pos;}
  if (pos + 4 > bytes.length) {return -1;}
  const intVarCount = readU32LE(bytes, pos);
  const tailStart = pos + 4;
  if (tailStart === bytes.length && intVarCount === 0) {return tailStart;}
  const tailEnd = tryMajikoiSTail(bytes, tailStart, intVarCount);
  if (tailEnd >= 0) {return tailEnd;}
  // English Update3.pac quirk: intVarCount=0x2029 with 0x0129 names.
  if (intVarCount === 0x2029) {
    const quirkEnd = tryMajikoiSTail(bytes, tailStart, 0x0129);
    if (quirkEnd >= 0) {return quirkEnd;}
  }
  if (mayBeCut && intVarCount <= bytes.length - tailStart && bytes[bytes.length - 1] !== 0) {
    let nulCount = 0;
    for (let i = tailStart; i < bytes.length; i++) {if (bytes[i] === 0) {nulCount++;}}
    if (nulCount < intVarCount) {return bytes.length;}
  }
  return -1;
}

function parseMajikoiSChunk(
  bytes: Uint8Array,
  start: number,
  mayBeCut: boolean,
): {codes: NexasCode[]; strings: Uint8Array[]; nextPos: number} | null {
  let pos = start;
  if (pos + 4 > bytes.length) {return null;}
  const initCount = readU32LE(bytes, pos);
  pos += 4;
  if (initCount > Math.floor((bytes.length - pos) / 8)) {return null;}
  pos += initCount * 8;
  if (pos + 4 > bytes.length) {return null;}
  const mainCount = readU32LE(bytes, pos);
  pos += 4;
  if (mainCount > Math.floor((bytes.length - pos) / 8)) {return null;}
  const codes = readCodes(bytes, pos, mainCount);
  pos += mainCount * 8;
  if (pos + 4 > bytes.length) {return null;}
  const strCount = readU32LE(bytes, pos);
  const strRes = readNulStrings(bytes, pos + 4, strCount);
  if (!strRes) {return null;}
  const nextPos = resolveMajikoiSTailEnd(bytes, strRes.nextPos, mayBeCut);
  return nextPos >= 0 ? {codes, strings: strRes.strings, nextPos} : null;
}

function hasVer100Header(bytes: Uint8Array): boolean {
  if (bytes.length < 33) {return false;}
  const header = "VER-1.00\0";
  for (let i = 0; i < header.length; i++) {
    if (bytes[i] !== header.charCodeAt(i)) {return false;}
  }
  return true;
}

function parseMajikoiS(bytes: Uint8Array): ParsedNexasScript | null {
  const hasHeader = hasVer100Header(bytes);
  const start = hasHeader ? 17 : 0;
  const main = parseMajikoiSChunk(bytes, start, true);
  if (!main) {return null;}
  const userFunctions: NexasUserFunction[] = [];
  let pos = main.nextPos;
  while (pos + 4 <= bytes.length) {
    const id = readU32LE(bytes, pos);
    const sub = parseMajikoiSChunk(bytes, pos + 4, false);
    if (!sub) {break;}
    userFunctions.push({id, codes: sub.codes, strings: sub.strings});
    pos = sub.nextPos;
  }
  return {format: "majikoi_s", hasHeader, codes: main.codes, strings: main.strings, userFunctions};
}

function parsePc(bytes: Uint8Array): ParsedNexasScript | null {
  if (bytes.length < 12) {return null;}
  const codeCount = readU32LE(bytes, 0);
  if (codeCount > Math.floor((bytes.length - 4) / 8)) {return null;}
  const strPos = 4 + codeCount * 8;
  if (strPos + 4 > bytes.length) {return null;}
  const strCount = readU32LE(bytes, strPos);
  const strRes = readNulStrings(bytes, strPos + 4, strCount);
  if (!strRes) {return null;}
  const codes = readCodes(bytes, 4, codeCount);
  if (!hasValidStringRefs(codes, strCount, true)) {return null;}
  return {format: "pc", hasHeader: false, codes, strings: strRes.strings, userFunctions: []};
}

function legacyHeaderSkip(bytes: Uint8Array): {pos: number; hasVer: boolean} | null {
  if (bytes.length >= 13 && bytes[0] === 0x56 && bytes[1] === 0x45 && bytes[2] === 0x52) {
    const unk = readU32LE(bytes, 9);
    const next = 13 + unk * 4;
    return next <= bytes.length ? {pos: next, hasVer: true} : null;
  }
  if (bytes.length >= 17 && bytes[4] === 0x56 && bytes[5] === 0x45 && bytes[6] === 0x52) {
    const unk = readU32LE(bytes, 13);
    const next = 17 + unk * 4;
    return next <= bytes.length ? {pos: next, hasVer: true} : null;
  }
  return {pos: 0, hasVer: false};
}

function isValidLegacyCountAt(bytes: Uint8Array, pos: number): boolean {
  if (pos + 4 > bytes.length) {return false;}
  const count = readU32LE(bytes, pos);
  return count > 0 && count < bytes.length / 8;
}

function readLegacyLengthStrings(bytes: Uint8Array, start: number, wideCounts: boolean): Uint8Array[] | null {
  if (start + 4 > bytes.length) {return [];}
  const strCount = readU32LE(bytes, start);
  let pos = start + (wideCounts ? 8 : 4);
  if (strCount > 1_000_000) {return null;}
  const strings: Uint8Array[] = [];
  for (let i = 0; i < strCount && pos + 4 <= bytes.length; i++) {
    const slen = readU32LE(bytes, pos);
    pos += 4;
    if (slen === 0 || pos + slen > bytes.length) {break;}
    strings.push(bytes.subarray(pos, pos + slen - 1));
    pos += slen;
  }
  return strings;
}

function parseLegacy(bytes: Uint8Array): ParsedNexasScript | null {
  const head = legacyHeaderSkip(bytes);
  if (!head || head.pos + 4 > bytes.length) {return null;}
  const initCount = readU32LE(bytes, head.pos);
  if (initCount > Math.floor(bytes.length / 8)) {return null;}
  const wideCounts = !isValidLegacyCountAt(bytes, head.pos + 4 + initCount * 8) &&
    isValidLegacyCountAt(bytes, head.pos + 8 + initCount * 8);
  let pos = head.pos + (wideCounts ? 8 : 4) + initCount * 8;
  if (pos + 4 > bytes.length) {return null;}
  let codeCount = readU32LE(bytes, pos);
  pos += wideCounts ? 8 : 4;
  if (codeCount > Math.floor((bytes.length - pos) / 8)) {
    pos = head.hasVer ? pos : 4;
    codeCount = initCount;
    if (codeCount > Math.floor((bytes.length - pos) / 8)) {return null;}
  }
  const codes = readCodes(bytes, pos, codeCount);
  const strings = readLegacyLengthStrings(bytes, pos + codeCount * 8, wideCounts);
  if (strings === null) {return null;}
  return {format: "legacy", hasHeader: head.hasVer, codes, strings, userFunctions: []};
}

/** Parse a NeXAS `.bin` bytecode script across Parfait, Aozora, Majikoi, Majikoi S/A, VER-1.00, and legacy formats. */
export function parseNexasScript(bytes: Uint8Array): ParsedNexasScript | null {
  if (bytes.length < 16) {return null;}
  if (hasVer100Header(bytes)) {return parseMajikoiS(bytes);}
  return parseMajikoiS(bytes) ?? parsePc(bytes) ?? parseLegacy(bytes);
}

function decoderForEncoding(encoding: NexasScriptEncoding, samples: readonly Uint8Array[], preferUtf8: boolean): TextDecoder {
  if (encoding === "utf8") {return utf8Loose;}
  if (encoding === "cp932") {return sjisDecoder;}
  if (encoding === "gbk") {return gbkDecoder;}
  if (encoding === "big5") {return big5Decoder;}
  let sawNonAscii = false;
  let allUtf8 = true;
  for (const sample of samples) {
    if (!sample.some(byte => byte >= 0x80)) {continue;}
    sawNonAscii = true;
    try {utf8Fatal.decode(sample);} catch {allUtf8 = false; break;}
  }
  if (allUtf8 && (sawNonAscii || preferUtf8)) {return utf8Loose;}
  return sjisDecoder;
}

type StackValue = {isString: boolean; val: number};
type CallSite = {
  codeIndex: number;
  funcId: number;
  argc: number;
  args: StackValue[];
  userFuncId: number | null;
};

function scanUnitCalls(codes: readonly NexasCode[], userFuncId: number | null): CallSite[] {
  const sites: CallSite[] = [];
  const stack: StackValue[] = [];
  let prevOp = -1;
  let lastImm = -1;
  for (let i = 0; i < codes.length; i++) {
    const {op, val} = codes[i]!;
    if (op === OP_LOAD_IMM) {
      lastImm = val;
      prevOp = op;
      continue;
    }
    if (op === OP_PUSH_ARG) {
      stack.push({isString: val === 1, val: prevOp === OP_LOAD_IMM ? lastImm : -1});
      prevOp = op;
      continue;
    }
    if (op === OP_CALL) {
      const argc = val >>> 16;
      const funcId = val & 0xffff;
      if (stack.length >= argc) {
        sites.push({codeIndex: i, funcId, argc, args: argc > 0 ? stack.slice(stack.length - argc) : [], userFuncId});
      }
      stack.length = stack.length >= argc ? stack.length - argc : 0;
      prevOp = op;
      continue;
    }
    if (op === OP_FUNC_START || op === OP_RETURN || op === OP_LINE_NO) {
      stack.length = 0;
    }
    prevOp = op;
  }
  return sites;
}

function isLikelyDialogueText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.length || assetLikePattern.test(trimmed) || identifierLikePattern.test(trimmed)) {return false;}
  return true;
}

function getDecodedString(table: readonly string[], arg: StackValue | undefined): string | null {
  if (!arg || !arg.isString || arg.val < 0 || arg.val >= table.length) {return null;}
  return table[arg.val]!;
}

type DecodedScriptUnit = {
  userFuncId: number | null;
  strings: string[];
  calls: CallSite[];
};

function decodeScriptUnits(parsed: ParsedNexasScript, encoding: NexasScriptEncoding): DecodedScriptUnit[] {
  const allRaw: Uint8Array[] = [...parsed.strings];
  for (const uf of parsed.userFunctions) {allRaw.push(...uf.strings);}
  const decoder = decoderForEncoding(encoding, allRaw, parsed.hasHeader);
  const units: DecodedScriptUnit[] = [{
    userFuncId: null,
    strings: parsed.strings.map(raw => decoder.decode(raw)),
    calls: scanUnitCalls(parsed.codes, null),
  }];
  for (const uf of parsed.userFunctions) {
    units.push({
      userFuncId: uf.id,
      strings: uf.strings.map(raw => decoder.decode(raw)),
      calls: scanUnitCalls(uf.codes, uf.id),
    });
  }
  return units;
}

function isChoiceCallShape(call: CallSite, strings: readonly string[]): boolean {
  if ((call.argc !== 2 && call.argc !== 3) || call.args[0]!.isString) {return false;}
  if (call.argc === 3 && call.args[2]!.isString) {return false;}
  const text = getDecodedString(strings, call.args[1]);
  return text !== null && isLikelyDialogueText(text);
}

function scoreUnitBuiltins(
  unit: DecodedScriptUnit,
  msgScores: Map<number, number>,
  choiceScores: Map<number, number>,
): void {
  for (let i = 0; i < unit.calls.length; i++) {
    const call = unit.calls[i]!;
    if (call.argc >= 2) {
      const spk = getDecodedString(unit.strings, call.args[call.argc - 2]);
      const msg = getDecodedString(unit.strings, call.args[call.argc - 1]);
      if (spk !== null && msg !== null && isLikelyDialogueText(msg)) {
        msgScores.set(call.funcId, (msgScores.get(call.funcId) ?? 0) + 1);
      }
    }
    if ((call.funcId & 0x8000) !== 0) {continue;}
    if (isChoiceCallShape(call, unit.strings)) {
      const nextWindow = unit.calls.slice(i + 1, i + 12);
      if (nextWindow.some(later => later.funcId === call.funcId + 1 && later.args.every(a => !a.isString))) {
        choiceScores.set(call.funcId, (choiceScores.get(call.funcId) ?? 0) + 1);
      }
    }
  }
}

function resolveWrappedMessageBuiltin(allUnits: readonly DecodedScriptUnit[], userFuncId: number): number | null {
  const counts = new Map<number, number>();
  for (const unit of allUnits) {
    if (unit.userFuncId !== userFuncId) {continue;}
    for (const call of unit.calls) {
      if ((call.funcId & 0x8000) === 0 && call.argc >= 2) {
        counts.set(call.funcId, (counts.get(call.funcId) ?? 0) + 1);
      }
    }
  }
  return pickTopBuiltin(counts);
}

function pickTopBuiltin(scores: ReadonlyMap<number, number>, excluded?: ReadonlySet<number>): number | null {
  let winner: number | null = null;
  let best = 0;
  for (const [id, score] of scores) {
    if (excluded?.has(id)) {continue;}
    if (score > best) {best = score; winner = id;}
  }
  return winner;
}

function detectBuiltinIds(allUnits: readonly DecodedScriptUnit[]): NexasBuiltinIds | null {
  const msgScores = new Map<number, number>();
  const choiceScores = new Map<number, number>();
  for (const unit of allUnits) {scoreUnitBuiltins(unit, msgScores, choiceScores);}
  const winner = pickTopBuiltin(msgScores);
  if (winner === null) {return null;}
  let messageId = winner;
  let messageWrapperId: number | null = null;
  if ((winner & 0x8000) !== 0) {
    const wrapped = resolveWrappedMessageBuiltin(allUnits, winner & 0x7fff);
    if (wrapped !== null) {
      messageId = wrapped;
      messageWrapperId = winner;
    }
  }
  const appendId = messageId + 1;
  const excluded = new Set<number>([messageId, appendId, ...(messageWrapperId !== null ? [messageWrapperId] : [])]);
  const choiceId = pickTopBuiltin(choiceScores, excluded);
  return {messageId, appendId, choiceId, ...(messageWrapperId !== null ? {messageWrapperId} : {})};
}

function makeEntryId(userFuncId: number | null, codeIndex: number): string {
  return userFuncId === null ? `c${codeIndex}` : `u${userFuncId}:c${codeIndex}`;
}

function pushCleanEntry(
  entries: VnTranslationEntry[],
  seenIds: Set<string>,
  input: {id: string; kind: "dialogue" | "choice"; speaker?: string; original: string},
): void {
  if (seenIds.has(input.id) || !nonWhitespacePattern.test(input.original) || input.original.includes("\0")) {return;}
  const tags = detectProtectedTags(input.original, "nexas");
  if (isPureSymbolOrNumber(input.original, tags)) {return;}
  seenIds.add(input.id);
  entries.push({
    id: input.id,
    kind: input.kind,
    ...(input.speaker ? {speaker: input.speaker} : {}),
    original: input.original,
    translation: "",
    ...(tags.length ? {tags} : {}),
    origHash: shortOriginalHash(input.original),
  });
}

function collectCallEntry(
  unit: DecodedScriptUnit,
  call: CallSite,
  builtins: NexasBuiltinIds,
  entries: VnTranslationEntry[],
  speakerSet: Set<string>,
  seenIds: Set<string>,
): void {
  const id = makeEntryId(call.userFuncId, call.codeIndex);
  const isMessageCall = call.funcId === builtins.messageId ||
    (builtins.messageWrapperId !== undefined && builtins.messageWrapperId !== null && call.funcId === builtins.messageWrapperId);
  if (isMessageCall && call.argc >= 2) {
    const spk = getDecodedString(unit.strings, call.args[call.argc - 2]);
    const msg = getDecodedString(unit.strings, call.args[call.argc - 1]);
    if (spk === null || msg === null) {return;}
    const cleanSpeaker = spk.trim();
    if (cleanSpeaker.length > 0 && !isPureSymbolOrNumber(cleanSpeaker, detectProtectedTags(cleanSpeaker, "nexas"))) {
      speakerSet.add(cleanSpeaker);
    }
    pushCleanEntry(entries, seenIds, {
      id,
      kind: "dialogue",
      ...(cleanSpeaker.length > 0 ? {speaker: cleanSpeaker} : {}),
      original: msg,
    });
    return;
  }
  if (call.funcId === builtins.appendId && call.argc >= 1) {
    const msg = getDecodedString(unit.strings, call.args[call.argc - 1]);
    if (msg !== null) {pushCleanEntry(entries, seenIds, {id, kind: "dialogue", original: msg});}
    return;
  }
  if (builtins.choiceId !== null && call.funcId === builtins.choiceId && isChoiceCallShape(call, unit.strings)) {
    const text = getDecodedString(unit.strings, call.args[1]);
    if (text !== null) {pushCleanEntry(entries, seenIds, {id, kind: "choice", original: text});}
  }
}

function extractEntriesFromUnits(
  units: readonly DecodedScriptUnit[],
  builtins: NexasBuiltinIds,
): {entries: VnTranslationEntry[]; speakers: string[]} {
  const entries: VnTranslationEntry[] = [];
  const speakerSet = new Set<string>();
  const seenIds = new Set<string>();
  for (const unit of units) {
    for (const call of unit.calls) {
      collectCallEntry(unit, call, builtins, entries, speakerSet, seenIds);
    }
  }
  return {entries, speakers: [...speakerSet].sort()};
}

/** Extract translatable dialogue, continuations, speakers, and choices from a single NeXAS `.bin` script. */
export function extractNexasScript(
  bytes: Uint8Array,
  options: {encoding?: NexasScriptEncoding; builtins?: NexasBuiltinIds} = {},
): {entries: VnTranslationEntry[]; speakers: string[]; builtins: NexasBuiltinIds | null} {
  const parsed = parseNexasScript(bytes);
  if (!parsed) {return {entries: [], speakers: [], builtins: null};}
  const units = decodeScriptUnits(parsed, options.encoding ?? "auto");
  const builtins = options.builtins ?? detectBuiltinIds(units);
  if (!builtins) {return {entries: [], speakers: [], builtins: null};}
  const extracted = extractEntriesFromUnits(units, builtins);
  return {...extracted, builtins};
}

/** Extract all translatable `.bin` scripts from a set of named NeXAS script buffers with corpus-wide builtin detection. */
export function extractNexasScriptSet(
  scripts: ReadonlyArray<{path: string; bytes: Uint8Array}>,
  options: {encoding?: NexasScriptEncoding} = {},
): {files: VnTranslationFile[]; speakers: string[]; builtins: NexasBuiltinIds | null} {
  const decoded: Array<{path: string; units: DecodedScriptUnit[]}> = [];
  const allUnits: DecodedScriptUnit[] = [];
  for (const script of scripts) {
    const parsed = parseNexasScript(script.bytes);
    if (!parsed) {continue;}
    const units = decodeScriptUnits(parsed, options.encoding ?? "auto");
    decoded.push({path: script.path.toLowerCase(), units});
    allUnits.push(...units);
  }
  const builtins = detectBuiltinIds(allUnits);
  if (!builtins) {return {files: [], speakers: [], builtins: null};}
  const files: VnTranslationFile[] = [];
  const speakerSet = new Set<string>();
  for (const item of decoded) {
    const extracted = extractEntriesFromUnits(item.units, builtins);
    for (const speaker of extracted.speakers) {speakerSet.add(speaker);}
    if (extracted.entries.length > 0) {files.push({path: item.path, entries: extracted.entries});}
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return {files, speakers: [...speakerSet].sort(), builtins};
}

/** Extract all translatable `.bin` scripts from a NeXAS `Script.pac` archive. */
export function extractNexasPacScripts(
  pacBytes: Uint8Array,
  options: NexasPacReadOptions & {encoding?: NexasScriptEncoding} = {},
): {files: VnTranslationFile[]; speakers: string[]; builtins: NexasBuiltinIds | null} {
  const archive = parseNexasPac(pacBytes);
  if (!archive) {throw new Error("RUNTIME_NEXAS_PAC_INVALID");}
  const scripts: Array<{path: string; bytes: Uint8Array}> = [];
  for (const entry of archive.entries) {
    if (!/\.bin$/iu.test(entry.name)) {continue;}
    const data = archive.readEntry(entry, options);
    if (data.length >= 16) {scripts.push({path: entry.name, bytes: data});}
  }
  return extractNexasScriptSet(scripts, {encoding: options.encoding});
}
