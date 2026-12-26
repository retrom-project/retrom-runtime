import {shortOriginalHash, type VnTranslationEntry, type VnTranslationEntryKind} from "./schema.js";
import {isPureSymbolOrNumber} from "./tokens.js";

type LineSpan = {
  id: string;
  line: number;
  start: number;
  end: number;
  kind: VnTranslationEntryKind;
  speaker?: string;
  original: string;
  tags: string[];
  mode: "text" | "speaker-hash" | "attr";
  quoteChar?: "\"" | "'" | "";
};

type TagToken = {
  kind: "tag";
  start: number;
  end: number;
  raw: string;
  name: string;
  bodyStart: number;
  body: string;
};

type TextToken = {
  kind: "text";
  start: number;
  end: number;
  raw: string;
};

type LineToken = TagToken | TextToken;

const attrTags: Readonly<Record<string, {attr: string; kind: VnTranslationEntryKind}>> = {
  glink: {attr: "text", kind: "choice"},
  ptext: {attr: "text", kind: "ui"},
  button: {attr: "hint", kind: "ui"},
  chara_new: {attr: "jname", kind: "speaker"},
  chara_ptext: {attr: "name", kind: "speaker"},
};

const scriptOpenTags = new Set(["iscript", "html", "macro"]);
const scriptCloseTags = new Set(["endscript", "endhtml", "endmacro"]);
const hasVisibleText = (value: string) => /[^\s\u3000]/u.test(value);

function parseTagName(body: string): string {
  const trimmed = body.trimStart();
  const match = /^([A-Za-z0-9_.-]+)/u.exec(trimmed);
  return match ? match[1]!.toLowerCase() : "";
}

function skipSpaces(text: string, index: number): number {
  let i = index;
  while (i < text.length && /\s/u.test(text[i]!)) {i++;}
  return i;
}

function readAttrValue(body: string, start: number): {valStart: number; valEnd: number; next: number; quoteChar: "\"" | "'" | ""} {
  const first = body[start];
  if (first === "\"" || first === "'") {
    let i = start + 1;
    while (i < body.length && body[i] !== first) {
      i += body[i] === "\\" && i + 1 < body.length ? 2 : 1;
    }
    return {valStart: start + 1, valEnd: i, next: i < body.length ? i + 1 : i, quoteChar: first};
  }
  let i = start;
  while (i < body.length && !/\s/u.test(body[i]!)) {i++;}
  return {valStart: start, valEnd: i, next: i, quoteChar: ""};
}

function findAttributeValueSpan(body: string, bodyOffset: number, attrName: string): {
  start: number; end: number; value: string; quoteChar: "\"" | "'" | "";
} | null {
  const target = attrName.toLowerCase();
  let i = 0;
  while (i < body.length && !/\s/u.test(body[i]!)) {i++;}
  while (i < body.length) {
    i = skipSpaces(body, i);
    const keyStart = i;
    while (i < body.length && /[A-Za-z0-9_.-]/u.test(body[i]!)) {i++;}
    const key = body.slice(keyStart, i).toLowerCase();
    i = skipSpaces(body, i);
    if (body[i] !== "=") {
      while (i < body.length && !/\s/u.test(body[i]!)) {i++;}
      continue;
    }
    i = skipSpaces(body, i + 1);
    if (i >= body.length) {break;}
    const parsed = readAttrValue(body, i);
    i = parsed.next;
    if (key === target) {
      return {
        start: bodyOffset + parsed.valStart,
        end: bodyOffset + parsed.valEnd,
        value: body.slice(parsed.valStart, parsed.valEnd),
        quoteChar: parsed.quoteChar,
      };
    }
  }
  return null;
}

const validTagNamePattern = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;

function findTagEnd(rawLine: string, tagStart: number): number {
  let i = tagStart + 1;
  let depth = 1;
  let quote = "";
  let quoteStart = -1;
  while (i < rawLine.length && depth > 0) {
    const ch = rawLine[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < rawLine.length) {i += 2; continue;}
      if (ch === quote) {quote = ""; quoteStart = -1;}
    } else if (ch === "\"" || ch === "'") {
      quote = ch;
      quoteStart = i;
    } else if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) {return i;}
    }
    i++;
  }
  if (quote && quoteStart > tagStart) {
    const fallback = rawLine.indexOf("]", quoteStart + 1);
    if (fallback > tagStart && validTagNamePattern.test(parseTagName(rawLine.slice(tagStart + 1, fallback)))) {
      return fallback;
    }
  }
  return -1;
}

function tokenizeLine(rawLine: string): LineToken[] {
  const tokens: LineToken[] = [];
  const leadTrim = rawLine.length - rawLine.trimStart().length;
  let textStart = rawLine[leadTrim] === "_" ? leadTrim + 1 : 0;
  let i = textStart;
  while (i < rawLine.length) {
    if (rawLine[i] !== "[") {i++; continue;}
    if (i > textStart) {
      tokens.push({kind: "text", start: textStart, end: i, raw: rawLine.slice(textStart, i)});
    }
    const endIdx = findTagEnd(rawLine, i);
    if (endIdx < 0) {
      tokens.push({kind: "text", start: i, end: rawLine.length, raw: rawLine.slice(i)});
      return tokens;
    }
    const body = rawLine.slice(i + 1, endIdx);
    tokens.push({kind: "tag", start: i, end: endIdx + 1, raw: rawLine.slice(i, endIdx + 1),
      name: parseTagName(body), bodyStart: i + 1, body});
    i = endIdx + 1;
    textStart = i;
  }
  if (textStart < rawLine.length) {
    tokens.push({kind: "text", start: textStart, end: rawLine.length, raw: rawLine.slice(textStart)});
  }
  return tokens;
}

function updateBlockState(trimmed: string, state: {inComment: boolean; inScript: boolean}): boolean {
  if (state.inComment) {
    if (trimmed === "*/") {state.inComment = false;}
    return true;
  }
  if (trimmed === "/*") {state.inComment = true; return true;}
  if (!trimmed || trimmed.startsWith(";") || trimmed.startsWith("*")) {return true;}
  if (state.inScript) {
    if (trimmed.includes("endscript") || trimmed.includes("endhtml") || trimmed.includes("endmacro")) {
      state.inScript = false;
    }
    return true;
  }
  return false;
}

function collectCharacterRegistry(lines: readonly string[]): Map<string, string> {
  const registry = new Map<string, string>();
  const state = {inComment: false, inScript: false};
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (updateBlockState(trimmed, state)) {continue;}
    if (trimmed.startsWith("@")) {
      const body = trimmed.slice(1);
      const name = parseTagName(body);
      if (scriptOpenTags.has(name)) {state.inScript = true;}
      else if (name === "chara_new") {registerCharaNew(body, registry);}
      continue;
    }
    for (const token of tokenizeLine(rawLine)) {
      if (token.kind !== "tag") {continue;}
      if (scriptOpenTags.has(token.name)) {state.inScript = true;}
      else if (scriptCloseTags.has(token.name)) {state.inScript = false;}
      else if (token.name === "chara_new") {registerCharaNew(token.body, registry);}
    }
  }
  return registry;
}

function registerCharaNew(body: string, registry: Map<string, string>) {
  const nameAttr = findAttributeValueSpan(body, 0, "name");
  if (!nameAttr?.value) {return;}
  const jnameAttr = findAttributeValueSpan(body, 0, "jname");
  registry.set(nameAttr.value, jnameAttr?.value || nameAttr.value);
}

function isDynamicAttrValue(value: string): boolean {
  const trimmed = value.trim();
  return !trimmed || trimmed.startsWith("&") || trimmed.startsWith("%") || trimmed.includes("[emb");
}

function scanTagAttribute(
  token: {name: string; body: string; bodyStart: number},
  lineIndex: number,
  tagIndex: number,
  registry: ReadonlyMap<string, string>,
  currentSpeaker: {value: string | undefined},
  spans: LineSpan[],
  speakers: Set<string>,
) {
  const rule = attrTags[token.name];
  if (!rule) {return;}
  const attr = findAttributeValueSpan(token.body, token.bodyStart, rule.attr);
  if (!attr || !hasVisibleText(attr.value) || isDynamicAttrValue(attr.value)) {return;}
  if (token.name === "chara_ptext") {
    if (registry.has(attr.value)) {
      currentSpeaker.value = registry.get(attr.value);
      return;
    }
    currentSpeaker.value = attr.value;
    speakers.add(attr.value);
  } else if (token.name === "chara_new") {
    speakers.add(attr.value);
  }
  spans.push({
    id: `L${lineIndex + 1}:tag${tagIndex}:${rule.attr}`,
    line: lineIndex,
    start: attr.start,
    end: attr.end,
    kind: rule.kind,
    original: attr.value,
    tags: [],
    mode: "attr",
    quoteChar: attr.quoteChar,
  });
}

function scanHashSpeakerLine(
  rawLine: string,
  lineIndex: number,
  registry: ReadonlyMap<string, string>,
  currentSpeaker: {value: string | undefined},
  spans: LineSpan[],
  speakers: Set<string>,
) {
  const hashIndex = rawLine.indexOf("#");
  const after = rawLine.slice(hashIndex + 1);
  const leadingSpaces = after.length - after.trimStart().length;
  const nameStart = hashIndex + 1 + leadingSpaces;
  const trimmed = after.trim();
  if (!trimmed) {currentSpeaker.value = undefined; return;}
  const colonIdx = trimmed.indexOf(":");
  const speakerName = (colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed).trim();
  if (!speakerName) {currentSpeaker.value = undefined; return;}
  if (registry.has(speakerName)) {
    currentSpeaker.value = registry.get(speakerName);
    return;
  }
  currentSpeaker.value = speakerName;
  speakers.add(speakerName);
  const rawSegment = colonIdx >= 0 ? after.slice(leadingSpaces, leadingSpaces + colonIdx) : after.slice(leadingSpaces);
  const nameEnd = nameStart + rawSegment.trimEnd().length;
  spans.push({
    id: `L${lineIndex + 1}:speaker`,
    line: lineIndex,
    start: nameStart,
    end: nameEnd,
    kind: "speaker",
    original: speakerName,
    tags: [],
    mode: "speaker-hash",
  });
}

function extractDialogueSpan(
  rawLine: string,
  tokens: readonly LineToken[],
  lineIndex: number,
  currentSpeaker: string | undefined,
  startsInLink: boolean,
  spans: LineSpan[],
) {
  let firstText = -1;
  let lastText = -1;
  let linkAtFirstText = startsInLink;
  let linkState = startsInLink;
  for (let idx = 0; idx < tokens.length; idx++) {
    const token = tokens[idx]!;
    if (token.kind === "tag") {
      if (token.name === "link") {linkState = true;}
      if (token.name === "endlink") {linkState = false;}
    } else if (hasVisibleText(token.raw)) {
      if (firstText === -1) {firstText = idx; linkAtFirstText = linkState;}
      lastText = idx;
    }
  }
  if (firstText === -1) {return;}
  let start = tokens[firstText]!.start;
  let end = tokens[lastText]!.end;
  const leading = rawLine.slice(start, end);
  const leadTrim = leading.length - leading.trimStart().length;
  const trailTrim = leading.length - leading.trimEnd().length;
  start += leadTrim;
  end -= trailTrim;
  if (start >= end) {return;}
  const original = rawLine.slice(start, end);
  if (!hasVisibleText(original)) {return;}
  const inlineTags: string[] = [];
  const seenTags = new Set<string>();
  for (let idx = firstText; idx <= lastText; idx++) {
    const token = tokens[idx]!;
    if (token.kind === "tag" && token.name !== "ruby" && !seenTags.has(token.raw)) {
      seenTags.add(token.raw);
      inlineTags.push(token.raw);
    }
  }
  spans.push({
    id: `L${lineIndex + 1}:text`,
    line: lineIndex,
    start,
    end,
    kind: linkAtFirstText ? "choice" : "dialogue",
    ...(currentSpeaker && !linkAtFirstText ? {speaker: currentSpeaker} : {}),
    original,
    tags: inlineTags,
    mode: "text",
  });
}

function scanBracketedLine(
  rawLine: string,
  lineIndex: number,
  registry: ReadonlyMap<string, string>,
  currentSpeaker: {value: string | undefined},
  inLink: {value: boolean},
  state: {inComment: boolean; inScript: boolean},
  spans: LineSpan[],
  speakers: Set<string>,
) {
  const tokens = tokenizeLine(rawLine);
  const startsInLink = inLink.value;
  let tagIndex = 0;
  let opensScript = false;
  for (const token of tokens) {
    if (token.kind !== "tag") {continue;}
    if (scriptOpenTags.has(token.name)) {opensScript = true; state.inScript = true; break;}
    if (scriptCloseTags.has(token.name)) {state.inScript = false; continue;}
    if (token.name === "link") {inLink.value = true;}
    if (token.name === "endlink") {inLink.value = false;}
    scanTagAttribute(token, lineIndex, tagIndex++, registry, currentSpeaker, spans, speakers);
  }
  if (!opensScript && !state.inScript) {
    extractDialogueSpan(rawLine, tokens, lineIndex, currentSpeaker.value, startsInLink, spans);
  }
}

function scanTyranoScriptLines(text: string): {lines: string[]; lineEnding: string; spans: LineSpan[]; speakers: string[]} {
  const lineEnding = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/u);
  const registry = collectCharacterRegistry(lines);
  const spans: LineSpan[] = [];
  const speakers = new Set<string>();
  const currentSpeaker: {value: string | undefined} = {value: undefined};
  const inLink = {value: false};
  const state = {inComment: false, inScript: false};

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const rawLine = lines[lineIndex]!;
    const trimmed = rawLine.trim();
    if (updateBlockState(trimmed, state)) {continue;}
    if (trimmed.startsWith("#")) {
      scanHashSpeakerLine(rawLine, lineIndex, registry, currentSpeaker, spans, speakers);
      continue;
    }
    if (trimmed.startsWith("@")) {
      const atPos = rawLine.indexOf("@");
      const body = rawLine.slice(atPos + 1);
      const name = parseTagName(body);
      if (scriptOpenTags.has(name)) {state.inScript = true; continue;}
      if (name === "link") {inLink.value = true;}
      if (name === "endlink") {inLink.value = false;}
      scanTagAttribute({name, body, bodyStart: atPos + 1}, lineIndex, 0, registry, currentSpeaker, spans, speakers);
      continue;
    }
    scanBracketedLine(rawLine, lineIndex, registry, currentSpeaker, inLink, state, spans, speakers);
  }
  return {lines, lineEnding, spans, speakers: [...speakers].sort()};
}

/** Extract translatable dialogue, speaker, choice, and UI entries from a TyranoScript `.ks` file. */
export function extractTyranoScriptScenario(text: string): {entries: VnTranslationEntry[]; speakers: string[]} {
  const scanned = scanTyranoScriptLines(text);
  const entries: VnTranslationEntry[] = [];
  for (const span of scanned.spans) {
    if (span.kind !== "speaker" && isPureSymbolOrNumber(span.original, span.tags)) {continue;}
    entries.push({
      id: span.id,
      kind: span.kind,
      ...(span.speaker ? {speaker: span.speaker} : {}),
      original: span.original,
      translation: "",
      ...(span.tags.length ? {tags: span.tags} : {}),
      origHash: shortOriginalHash(span.original),
    });
  }
  return {entries, speakers: scanned.speakers};
}

function formatReplacement(span: LineSpan, translated: string): string {
  if (span.mode === "attr") {
    const clean = translated.replace(/\r?\n/gu, " ");
    if (span.quoteChar === "\"") {return clean.replace(/"/gu, "”");}
    if (span.quoteChar === "'") {return clean.replace(/'/gu, "’");}
    return clean.replace(/[\s\]]/gu, "_");
  }
  if (span.mode === "speaker-hash") {
    return translated.replace(/[\r\n:]/gu, " ").trim();
  }
  return translated.replace(/\r?\n/gu, "[r]");
}

/** Rewrite a TyranoScript `.ks` file in memory using translated entries and speaker mappings. */
export function applyTyranoScriptTranslation(
  text: string,
  entriesById: ReadonlyMap<string, string>,
  speakers: Readonly<Record<string, string>>,
): string {
  const scanned = scanTyranoScriptLines(text);
  const replacementsByLine = new Map<number, Array<{start: number; end: number; value: string}>>();
  for (const span of scanned.spans) {
    const direct = entriesById.get(span.id);
    const speakerFallback = span.kind === "speaker" ? speakers[span.original] : undefined;
    const translated = direct && direct.length > 0 ? direct
      : speakerFallback && speakerFallback.length > 0 ? speakerFallback : "";
    if (!translated || translated === span.original) {continue;}
    const list = replacementsByLine.get(span.line) ?? [];
    list.push({start: span.start, end: span.end, value: formatReplacement(span, translated)});
    replacementsByLine.set(span.line, list);
  }
  if (replacementsByLine.size === 0) {return text;}
  const out = [...scanned.lines];
  for (const [lineIndex, replacements] of replacementsByLine) {
    replacements.sort((left, right) => right.start - left.start);
    let line = out[lineIndex]!;
    for (const item of replacements) {
      line = line.slice(0, item.start) + item.value + line.slice(item.end);
    }
    out[lineIndex] = line;
  }
  return out.join(scanned.lineEnding);
}
