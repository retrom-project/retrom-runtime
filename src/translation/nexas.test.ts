// @vitest-environment node
import {describe, expect, it} from "vitest";
import {zlibSync} from "fflate";
import {createVnTranslationDocument, mergeTranslationWithSource} from "./schema.js";
import {compileRetromTextHook, decodeRetromTextHookBinary} from "./text-hook.js";
import {
  autoRepairTranslation,
  detectProtectedTags,
  detokenizeProtectedText,
  isPureSymbolOrNumber,
  tokenizeProtectedText,
} from "./tokens.js";
import {validateStandaloneTranslationPack} from "./formats.js";
import {huffmanDecode, lzssDecompress, parseNexasPac} from "./nexas-pac.js";
import {extractNexasPacScripts, extractNexasScript, parseNexasScript} from "./nexas.js";

const utf8 = (text: string) => new TextEncoder().encode(text);

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {out.set(part, pos); pos += part.byteLength;}
  return out;
}

function u32(value: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, value >>> 0, true);
  return buf;
}

function encodeInstructions(pairs: ReadonlyArray<readonly [number, number]>): Uint8Array {
  const out = new Uint8Array(pairs.length * 8);
  const view = new DataView(out.buffer);
  for (let i = 0; i < pairs.length; i++) {
    view.setUint32(i * 8, pairs[i]![0] >>> 0, true);
    view.setUint32(i * 8 + 4, pairs[i]![1] >>> 0, true);
  }
  return out;
}

function encodeNulStrings(strings: readonly string[]): Uint8Array {
  return concatBytes(strings.map(item => concatBytes([utf8(item), Uint8Array.of(0)])));
}

function buildPcScript(codes: ReadonlyArray<readonly [number, number]>, strings: readonly string[]): Uint8Array {
  return concatBytes([
    u32(codes.length),
    encodeInstructions(codes),
    u32(strings.length),
    encodeNulStrings(strings),
  ]);
}

function buildMajikoiSChunk(
  codes: ReadonlyArray<readonly [number, number]>,
  strings: readonly string[],
  options: {intVars?: string[]; strVars?: string[]; intVarCountOverride?: number; cutTail?: boolean} = {},
): Uint8Array {
  const intVars = options.intVars ?? [];
  const strVars = options.strVars ?? [];
  const parts: Uint8Array[] = [
    u32(0), // initCount
    u32(codes.length),
    encodeInstructions(codes),
    u32(strings.length),
    encodeNulStrings(strings),
    u32(options.intVarCountOverride ?? intVars.length),
    encodeNulStrings(intVars),
  ];
  if (options.cutTail) {
    const joined = concatBytes(parts);
    return joined.subarray(0, joined.length - 1);
  }
  parts.push(u32(strVars.length), encodeNulStrings(strVars), u32(0));
  return concatBytes(parts);
}

function buildLegacyScript(codes: ReadonlyArray<readonly [number, number]>, strings: readonly string[]): Uint8Array {
  const strParts = strings.map(item => {
    const encoded = utf8(item);
    return concatBytes([u32(encoded.length + 1), encoded, Uint8Array.of(0)]);
  });
  return concatBytes([
    utf8("VER1.00\0\0"),
    u32(0), // unkCount
    u32(0), // initCount
    u32(codes.length),
    encodeInstructions(codes),
    u32(strings.length),
    ...strParts,
  ]);
}

function callInsts(funcId: number, args: ReadonlyArray<{str?: number; int?: number}>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const arg of args) {
    if (arg.str !== undefined) {
      out.push([0, arg.str], [5, 1]);
    } else {
      out.push([0, arg.int ?? 0], [5, 0]);
    }
  }
  out.push([7, ((args.length << 16) | funcId) >>> 0]);
  return out;
}

class MsbBitWriter {
  private bytes: number[] = [];
  private cur = 0;
  private count = 0;

  writeBits(val: number, bits: number): void {
    for (let i = bits - 1; i >= 0; i--) {
      this.cur = (this.cur << 1) | ((val >>> i) & 1);
      this.count++;
      if (this.count === 8) {
        this.bytes.push(this.cur);
        this.cur = 0;
        this.count = 0;
      }
    }
  }

  finish(): Uint8Array {
    if (this.count > 0) {
      this.bytes.push(this.cur << (8 - this.count));
      this.cur = 0;
      this.count = 0;
    }
    return Uint8Array.from(this.bytes);
  }
}

/** Deterministic canonical-like fixed-depth Huffman encoder matching NeXAS MSB bitstream format. */
function huffmanEncode(plain: Uint8Array): Uint8Array {
  const unique = [...new Set(plain)].sort((a, b) => a - b);
  if (unique.length === 0) {return new Uint8Array(0);}
  type Node = {leaf?: number; left?: Node; right?: Node};
  let nodes: Node[] = unique.map(b => ({leaf: b}));
  if (nodes.length === 1) {nodes.push({leaf: (unique[0]! + 1) & 0xff});}
  while (nodes.length > 1) {
    const next: Node[] = [];
    for (let i = 0; i < nodes.length; i += 2) {
      if (i + 1 < nodes.length) {next.push({left: nodes[i], right: nodes[i + 1]});}
      else {next.push(nodes[i]!);}
    }
    nodes = next;
  }
  const root = nodes[0]!;
  const codes = new Map<number, {bits: number; len: number}>();
  const writer = new MsbBitWriter();
  function emitTree(node: Node, bits: number, len: number): void {
    if (node.leaf !== undefined) {
      writer.writeBits(0, 1);
      writer.writeBits(node.leaf, 8);
      codes.set(node.leaf, {bits, len});
      return;
    }
    writer.writeBits(1, 1);
    emitTree(node.left!, bits << 1, len + 1);
    emitTree(node.right!, (bits << 1) | 1, len + 1);
  }
  emitTree(root, 0, 0);
  for (const byte of plain) {
    const code = codes.get(byte)!;
    writer.writeBits(code.bits, code.len);
  }
  return writer.finish();
}

function lzssCompressLiteralAndBackref(plain: Uint8Array): Uint8Array {
  // Emit literal chunks with LSB flag byte 0xff for clean round-trip verification.
  const out: number[] = [];
  for (let i = 0; i < plain.length; i += 8) {
    const slice = plain.subarray(i, Math.min(plain.length, i + 8));
    out.push(0xff, ...slice);
  }
  return Uint8Array.from(out);
}

function buildInlinePacV1(
  entries: ReadonlyArray<{name: string; raw: Uint8Array; unpackedSize: number}>,
  packType: number,
  nameLen: 0x20 | 0x40 = 0x40,
  fourthByte = 0x00,
): Uint8Array {
  const header = new Uint8Array(12);
  header[0] = 0x50; header[1] = 0x41; header[2] = 0x43; header[3] = fourthByte;
  const hv = new DataView(header.buffer);
  hv.setUint32(4, entries.length, true);
  hv.setUint32(8, packType, true);
  const entrySize = nameLen + 12;
  const table = new Uint8Array(entries.length * entrySize);
  let offset = 12 + table.length;
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i]!;
    const base = i * entrySize;
    table.set(utf8(item.name).subarray(0, nameLen - 1), base);
    const tv = new DataView(table.buffer, base + nameLen, 12);
    tv.setUint32(0, offset, true);
    tv.setUint32(4, item.unpackedSize, true);
    tv.setUint32(8, item.raw.length, true);
    offset += item.raw.length;
  }
  return concatBytes([header, table, ...entries.map(item => item.raw)]);
}

function buildTailHuffmanPacV1(
  entries: ReadonlyArray<{name: string; raw: Uint8Array; unpackedSize: number}>,
  packType: number,
  fourthByte = 0x75,
): Uint8Array {
  const header = new Uint8Array(12);
  header[0] = 0x50; header[1] = 0x41; header[2] = 0x43; header[3] = fourthByte;
  const hv = new DataView(header.buffer);
  hv.setUint32(4, entries.length, true);
  hv.setUint32(8, packType, true);
  const rawTable = new Uint8Array(entries.length * 0x4c);
  let offset = 12;
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i]!;
    const base = i * 0x4c;
    rawTable.set(utf8(item.name).subarray(0, 0x3f), base);
    const tv = new DataView(rawTable.buffer, base + 0x40, 12);
    tv.setUint32(0, offset, true);
    tv.setUint32(4, item.unpackedSize, true);
    tv.setUint32(8, item.raw.length, true);
    offset += item.raw.length;
  }
  const encodedTable = huffmanEncode(rawTable);
  const obfuscated = encodedTable.map(byte => (~byte) & 0xff);
  return concatBytes([header, ...entries.map(item => item.raw), obfuscated, u32(obfuscated.length)]);
}

function buildPacV0(entries: ReadonlyArray<{name: string; raw: Uint8Array}>): Uint8Array {
  const tableParts: Uint8Array[] = [];
  let relOffset = 0;
  for (const item of entries) {
    const nameBytes = utf8(item.name).map(b => (~b) & 0xff);
    tableParts.push(nameBytes, Uint8Array.of(0), u32(relOffset), u32(item.raw.length));
    relOffset += item.raw.length;
  }
  const table = concatBytes(tableParts);
  const headerSize = 7 + table.length;
  return concatBytes([utf8("PAC"), u32(headerSize), table, ...entries.map(item => item.raw)]);
}

describe("NeXAS PAC archive reader, script extractor, and @-tag protection", () => {
  it("parses V0 and V1 (inline 0x20/0x40 & tail Huffman) PAC archives across None/LZSS/Huffman/Deflate/Zstd", () => {
    const payloadA = utf8("NeXAS script payload A — repeated repeated repeated!");
    const payloadB = utf8("NeXAS payload B");

    // 1. V1 inline 0x20 None
    const pacNone = parseNexasPac(buildInlinePacV1([{name: "001.bin", raw: payloadA, unpackedSize: payloadA.length}], 0, 0x20));
    expect(pacNone?.version).toBe(1);
    expect(pacNone?.readEntry(pacNone.entries[0]!)).toEqual(payloadA);

    // 2. V1 inline 0x40 LZSS (including ring back-reference verification)
    const lzssStream = Uint8Array.of(0x07, 0x41, 0x42, 0x43, 0xee, 0xf0); // "ABC" + copy 3 from ring[0xFEE] -> "ABCABC"
    expect(new TextDecoder().decode(lzssDecompress(lzssStream, 6))).toBe("ABCABC");
    const pacLzss = parseNexasPac(buildInlinePacV1([
      {name: "lz.bin", raw: lzssCompressLiteralAndBackref(payloadA), unpackedSize: payloadA.length},
    ], 1, 0x40));
    expect(pacLzss?.readEntry(pacLzss.entries[0]!)).toEqual(payloadA);

    // 3. V1 tail Huffman index + Huffman-compressed entry
    const huffBytes = huffmanEncode(payloadA);
    expect(huffmanDecode(huffBytes, payloadA.length)).toEqual(payloadA);
    const pacHuff = parseNexasPac(buildTailHuffmanPacV1([
      {name: "huff.bin", raw: huffBytes, unpackedSize: payloadA.length},
    ], 2));
    expect(pacHuff?.entries.map(e => e.name)).toEqual(["huff.bin"]);
    expect(pacHuff?.readEntry(pacHuff.entries[0]!)).toEqual(payloadA);

    // 4. V1 tail Huffman index + DeflateOrNone (type 4: one compressed, one stored raw)
    const zlibA = zlibSync(payloadA);
    const pacDeflate = parseNexasPac(buildTailHuffmanPacV1([
      {name: "s01.bin", raw: zlibA, unpackedSize: payloadA.length},
      {name: "s02.bin", raw: payloadB, unpackedSize: payloadB.length},
    ], 4));
    expect(pacDeflate?.readEntry(pacDeflate.entries[0]!)).toEqual(payloadA);
    expect(pacDeflate?.readEntry(pacDeflate.entries[1]!)).toEqual(payloadB);

    // 5. V1 ZstdOrNone (type 7) via pluggable callback and error when callback omitted
    const fakeZstd = Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3);
    const pacZstd = parseNexasPac(buildInlinePacV1([
      {name: "z.bin", raw: fakeZstd, unpackedSize: payloadB.length},
    ], 7));
    expect(() => pacZstd!.readEntry(pacZstd!.entries[0]!)).toThrow("NEXAS_ZSTD_UNSUPPORTED");
    expect(pacZstd!.readEntry(pacZstd!.entries[0]!, {zstdDecompress: () => payloadB})).toEqual(payloadB);

    // 6. V0 encrypted names
    const pacV0 = parseNexasPac(buildPacV0([{name: "START.BIN", raw: payloadB}]));
    expect(pacV0?.version).toBe(0);
    expect(pacV0?.entries[0]?.name).toBe("START.BIN");
    expect(pacV0?.readEntry(pacV0.entries[0]!)).toEqual(payloadB);

    // 7. Reject SoftPAL PAC v2 ("PAC ") and malformed entry offset < indexEnd
    const softpal = buildInlinePacV1([{name: "TEXT.DAT", raw: payloadB, unpackedSize: payloadB.length}], 0, 0x20, 0x20);
    expect(parseNexasPac(softpal)).toBeNull();
    const badOffset = buildInlinePacV1([{name: "bad.bin", raw: payloadB, unpackedSize: payloadB.length}], 0, 0x20);
    new DataView(badOffset.buffer).setUint32(12 + 0x20, 4, true); // offset=4 < indexEnd=56
    expect(parseNexasPac(badOffset)).toBeNull();
  });

  it("extracts dialogue, appends, speakers, and choices across Parfait/Aozora/Majikoi/MajikoiS/MajikoiA/VER-1.00/legacy scripts", () => {
    // 1. Majikoi / BaldrSky parse_pc (0x159 Message, 0x15a AppendMessage, 0x0a8/0x0a9 AddChoice/RunChoice)
    const majikoiStrings = ["歩", "@vB0001おはよう@n世界", "……", "続きの台詞@k", "教室へ行く", "屋上へ行く"];
    const majikoiCodes = [
      ...callInsts(0x159, [{int: 1}, {int: -1}, {str: 0}, {str: 1}]),
      ...callInsts(0x159, [{int: 1}, {int: -1}, {str: 0}, {str: 2}]),
      ...callInsts(0x15a, [{str: 3}]),
      ...callInsts(0x0a8, [{int: 0}, {str: 4}, {int: 0}]),
      ...callInsts(0x0a8, [{int: 1}, {str: 5}, {int: 0}]),
      ...callInsts(0x0a9, [{int: 0}, {int: 0}, {int: 0}, {int: 1}]),
    ];
    const majikoiRes = extractNexasScript(buildPcScript(majikoiCodes, majikoiStrings), {encoding: "utf8"});
    expect(majikoiRes.builtins).toEqual({messageId: 0x159, appendId: 0x15a, choiceId: 0x0a8});
    expect(majikoiRes.speakers).toEqual(["歩"]);
    expect(majikoiRes.entries.map(e => [e.id, e.kind, e.speaker ?? null, e.original, e.tags ?? []])).toEqual([
      ["c8", "dialogue", "歩", "@vB0001おはよう@n世界", ["@vB0001", "@n"]],
      ["c20", "dialogue", null, "続きの台詞@k", ["@k"]],
      ["c27", "choice", null, "教室へ行く", []],
      ["c34", "choice", null, "屋上へ行く", []],
    ]);

    // 2. Parfait parse_pc (0x004 Message 2-arg, 0x00d/0x00e AddChoice/RunChoice)
    const parfaitRes = extractNexasScript(buildPcScript([
      ...callInsts(0x004, [{str: 0}, {str: 1}]),
      ...callInsts(0x00d, [{int: 0}, {str: 2}]),
      ...callInsts(0x00e, []),
    ], ["由飛", "@g－いらっしゃいませ！", "コーヒーを頼む"]), {encoding: "utf8"});
    expect(parfaitRes.builtins).toEqual({messageId: 0x004, appendId: 0x005, choiceId: 0x00d});
    expect(parfaitRes.entries.map(e => [e.kind, e.original, e.tags ?? []])).toEqual([
      ["dialogue", "@g－いらっしゃいませ！", ["@g－"]],
      ["choice", "コーヒーを頼む", []],
    ]);

    // 3. Majikoi A / HitMe parse_majikoi_s (0x067 Message, 0x068 Append, 0x05e/0x05f Choice + user function u0 + VER-1.00)
    const mainChunk = buildMajikoiSChunk([
      ...callInsts(0x067, [{int: 2}, {int: 0}, {str: 0}, {str: 1}]),
      ...callInsts(0x068, [{str: 2}]),
      ...callInsts(0x05e, [{int: 0}, {str: 3}, {int: 0}]),
      ...callInsts(0x05f, [{int: 0}, {int: 0}]),
    ], ["詩桜", "@r須藤@すどう@@r雅@まさ@さん@g00", "よろしくお願いします", "一緒に帰る"], {intVars: ["v0"], strVars: ["s0"]});
    const userFuncChunk = buildMajikoiSChunk([
      ...callInsts(0x067, [{int: 3}, {int: 0}, {str: 0}, {str: 1}]),
    ], ["歩", "ユーザー関数内の台詞"]);
    const ver100Header = concatBytes([utf8("VER-1.00\0"), u32(1), u32(0)]);
    const hitmeBin = concatBytes([ver100Header, mainChunk, u32(0), userFuncChunk]);
    const parsedHitme = parseNexasScript(hitmeBin);
    expect(parsedHitme?.format).toBe("majikoi_s");
    expect(parsedHitme?.hasHeader).toBe(true);
    expect(parsedHitme?.userFunctions).toHaveLength(1);
    const hitmeRes = extractNexasScript(hitmeBin);
    expect(hitmeRes.builtins).toEqual({messageId: 0x067, appendId: 0x068, choiceId: 0x05e});
    expect(hitmeRes.speakers).toEqual(["歩", "詩桜"]);
    expect(hitmeRes.entries.map(e => [e.id, e.kind, e.original, e.tags ?? []])).toEqual([
      ["c8", "dialogue", "@r須藤@すどう@@r雅@まさ@さん@g00", ["@r須藤@すどう@", "@r雅@まさ@", "@g00"]],
      ["c11", "dialogue", "よろしくお願いします", []],
      ["c18", "choice", "一緒に帰る", []],
      ["u0:c8", "dialogue", "ユーザー関数内の台詞", []],
    ]);

    // 4. Update3 intVarCount=0x2029 quirk & cut-tail quirk
    const names297 = Array.from({length: 0x0129}, (_, idx) => `v${idx}`);
    const quirkBin = buildMajikoiSChunk(
      callInsts(0x05d, [{int: 0}, {int: 0}, {str: 0}, {str: 1}]),
      ["大和", "Update3互換テスト"],
      {intVars: names297, intVarCountOverride: 0x2029},
    );
    expect(extractNexasScript(quirkBin, {encoding: "utf8"}).entries[0]?.original).toBe("Update3互換テスト");
    const cutBin = buildMajikoiSChunk(
      callInsts(0x05d, [{int: 0}, {int: 0}, {str: 0}, {str: 1}]),
      ["大和", "カット済みテスト"],
      {intVars: ["varA", "varB"], cutTail: true},
    );
    expect(extractNexasScript(cutBin, {encoding: "utf8"}).entries[0]?.original).toBe("カット済みテスト");

    // 5. Legacy VER script container
    const legacyBin = buildLegacyScript(
      callInsts(0x004, [{str: 0}, {str: 1}]),
      ["レガシー", "古いフォーマットの台詞"],
    );
    expect(extractNexasScript(legacyBin, {encoding: "utf8"}).entries[0]?.original).toBe("古いフォーマットの台詞");

    // 6. Whole Script.pac extraction + RTXTTHK1 binary compilation
    const pac = buildTailHuffmanPacV1([
      {name: "001.bin", raw: zlibSync(hitmeBin), unpackedSize: hitmeBin.length},
      {name: "002.bin", raw: zlibSync(buildMajikoiSChunk(
        callInsts(0x067, [{int: 0}, {int: 0}, {str: 0}, {str: 1}]),
        ["詩桜", "次のシーンです"],
      )), unpackedSize: buildMajikoiSChunk(
        callInsts(0x067, [{int: 0}, {int: 0}, {str: 0}, {str: 1}]),
        ["詩桜", "次のシーンです"],
      ).length},
    ], 4);
    const extracted = extractNexasPacScripts(pac);
    expect(extracted.files.map(f => f.path)).toEqual(["001.bin", "002.bin"]);
    const doc = createVnTranslationDocument({
      engine: "nexas",
      sourceDigest: "a".repeat(64),
      extractedAt: "2027-01-02T00:00:00Z",
      speakers: {歩: "步", 詩桜: "诗樱"},
      files: extracted.files.map(f => ({
        path: f.path,
        entries: f.entries.map(e => ({
          ...e,
          translation: e.original === "ユーザー関数内の台詞" ? "用户函数内的台词"
            : e.original === "次のシーンです" ? "下一个场景" : "",
        })),
      })),
    });
    const compiled = compileRetromTextHook(doc);
    expect(compiled).not.toBeNull();
    expect(decodeRetromTextHookBinary(compiled!.binary)).toMatchObject({
      fontPriority: true,
      speakers: {歩: "步", 詩桜: "诗樱"},
      byId: {
        "001.bin\0u0:c8": "用户函数内的台词",
        "002.bin\0c8": "下一个场景",
      },
      byText: {
        ユーザー関数内の台詞: "用户函数内的台词",
        次のシーンです: "下一个场景",
      },
    });
  });

  it("protects, tokenizes, auto-repairs, and strictly validates all NeXAS @ control codes without false positives", () => {
    const rich =
      "@vS050_A1_0001@V01@b-50@b@hA01_01@H@s0002@w0100@t0500@o100@f12@m16@i01@g00" +
      "@r須藤@すどう@@r雅@まさ@のHP=%d@n@p@k@a@e@c@l@d@@test";
    const tags = detectProtectedTags(rich, "nexas");
    expect(tags).toEqual([
      "@vS050_A1_0001", "@V01", "@b-50", "@b", "@hA01_01", "@H", "@s0002", "@w0100", "@t0500",
      "@o100", "@f12", "@m16", "@i01", "@g00", "@r須藤@すどう@", "@r雅@まさ@",
      "@n", "@p", "@k", "@a", "@e", "@c", "@l", "@d", "@@",
    ]);

    // Email addresses must NOT be misclassified as @e control tags, and non-nexas engines stay untouched.
    expect(detectProtectedTags("contact foo@example.com for info", "nexas")).toEqual([]);
    expect(detectProtectedTags("hello @n @vS001 @k", "kirikiri")).toEqual([]);

    // Ruby-only strings retain translatable base text, while control-code + punctuation-only lines are filtered as noise.
    expect(isPureSymbolOrNumber("@r須藤@すどう@", ["@r須藤@すどう@"])).toBe(false);
    expect(isPureSymbolOrNumber("@vS001@n……！？@k", ["@vS001", "@n", "@k"])).toBe(true);

    // Tokenize -> fuzzy detokenize -> exact round-trip including touching rubies.
    const tok = tokenizeProtectedText(rich, tags);
    expect(tok.tokenized).toContain("⟦T15⟧⟦T16⟧のHP=⟦T17⟧⟦T18⟧");
    const detok = detokenizeProtectedText(rich, tags, tok.tokenized.replace("のHP=", "的HP=").replace("⟦T15⟧", "【T15】"));
    expect(detok).toMatchObject({text: rich.replace("のHP=", "的HP="), fuzzyFixed: true});

    // Auto-repair fullwidth ＠ tags and raw newline -> @n, while rejecting dropped tags in strict validation.
    expect(autoRepairTranslation("おはよう@n世界", ["@n"], "早上好\n世界")).toEqual({text: "早上好@n世界", autoFixed: true});
    expect(autoRepairTranslation("@s0002強調@@", ["@s0002", "@@"], "＠ｓ０００２强调＠＠")).toEqual({text: "@s0002強調@@".replace("強調", "强调"), autoFixed: true});

    const source = createVnTranslationDocument({
      engine: "nexas",
      sourceDigest: "b".repeat(64),
      extractedAt: "2027-01-02T00:00:00Z",
      speakers: {},
      files: [{
        path: "001.bin",
        entries: [
          {id: "c1", kind: "dialogue", original: "@vS001おはよう@n世界", translation: "", tags: ["@vS001", "@n"], origHash: "11111111"},
          {id: "c2", kind: "dialogue", original: "進捗 %d%% @g00", translation: "", tags: ["@g00"], origHash: "22222222"},
        ],
      }],
    });
    const merged = mergeTranslationWithSource(source, {
      ...source,
      files: [{
        path: "001.bin",
        entries: [
          {...source.files[0]!.entries[0]!, translation: "@vS001早上好\n世界"},
          {...source.files[0]!.entries[1]!, translation: "进度 %d%%"}, // missing @g00 -> rejected!
        ],
      }],
    });
    expect(merged.report).toMatchObject({translatedEntries: 1, autoFixedEntries: 1});
    expect(merged.document.files[0]!.entries[0]!.translation).toBe("@vS001早上好@n世界");
    expect(merged.issues.map(issue => issue.code)).toEqual(["TAG_MISMATCH_FALLBACK"]);

    // Standalone ParaTranz validation with engine="nexas" auto-detects NeXAS @ codes.
    const standalone = validateStandaloneTranslationPack([
      {key: "001.bin#c1", original: "@vS001おはよう@n世界", translation: "@vS001早上好＠ｎ世界"},
      {key: "001.bin#c2", original: "ここだ@k", translation: "就是这里"},
    ], "nexas");
    expect(standalone.report).toMatchObject({translatedEntries: 1, autoFixedEntries: 1});
    expect(standalone.document.files[0]!.entries[0]!.translation).toBe("@vS001早上好@n世界");
    expect(standalone.issues.map(issue => issue.code)).toEqual(["TAG_MISMATCH_FALLBACK"]);
  });

  it("extracts dialogue routed through a user-function Message wrapper (0x8000 | uid -> builtin) plus AppendMessage and AddChoice", () => {
    const wrapperUid = 0x74;
    const wrapperCallId = 0x8000 | wrapperUid;
    const messageBuiltin = 0x67;
    const appendBuiltin = 0x68;
    const choiceBuiltin = 0x60;
    const runChoiceBuiltin = 0x61;

    const mainCodes: Array<[number, number]> = [
      // Non-dialogue identifier call that must not outscore real dialogue
      ...callInsts(0x1d3, [{str: 0}, {str: 1}]),
      // Wrapper dialogue call #1 (char_id, face_row, speaker, text)
      ...callInsts(wrapperCallId, [{int: 20}, {int: 0xffffffff}, {str: 2}, {str: 3}]),
      // Direct AppendMessage call (0x67 + 1 = 0x68)
      ...callInsts(appendBuiltin, [{str: 4}]),
      // Choice call + RunChoice
      ...callInsts(choiceBuiltin, [{int: 0}, {str: 5}, {int: 0}]),
      ...callInsts(runChoiceBuiltin, []),
    ];
    const mainStrings = ["0", "EVENT_", "蒼", "@b来世があるなら、また友として生まれますように。", "@n続きの台詞@k", "受け入れる"];
    // User function 0x74 forwards 4 args to builtin 0x67
    const wrapperCodes = callInsts(messageBuiltin, [{int: 0}, {int: 0}, {str: 0}, {str: 0}]);
    const bin = concatBytes([
      buildMajikoiSChunk(mainCodes, mainStrings),
      u32(wrapperUid),
      buildMajikoiSChunk(wrapperCodes, [""]),
    ]);
    const extracted = extractNexasScript(bin);
    expect(extracted.builtins).toEqual({
      messageId: messageBuiltin,
      appendId: appendBuiltin,
      choiceId: choiceBuiltin,
      messageWrapperId: wrapperCallId,
    });
    expect(extracted.speakers).toEqual(["蒼"]);
    expect(extracted.entries.map(e => ({kind: e.kind, speaker: e.speaker, original: e.original, tags: e.tags}))).toEqual([
      {kind: "dialogue", speaker: "蒼", original: "@b来世があるなら、また友として生まれますように。", tags: ["@b"]},
      {kind: "dialogue", speaker: undefined, original: "@n続きの台詞@k", tags: ["@n", "@k"]},
      {kind: "choice", speaker: undefined, original: "受け入れる", tags: undefined},
    ]);
  });
});
