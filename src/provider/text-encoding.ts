export type TextEncodingName = "auto" | "cp932" | "gbk" | "big5" | "utf8";
export type ResolvedTextEncoding = "cp932" | "gbk" | "big5" | "utf8";

export type TextEncodingScore = {
  encoding: ResolvedTextEncoding;
  valid: boolean;
  errors: number;
  hasMojibake: boolean;
  sjisKana: number;
  sjisHalfwidthKana: number;
  gbkHanzi: number;
  gbkRare: number;
  big5Common: number;
  wideChars: number;
  utf8MultiByte: number;
};

export type TextEncodingDetection = {
  encoding: ResolvedTextEncoding;
  reason: string;
  isBinary: boolean;
  scores: Record<ResolvedTextEncoding, TextEncodingScore>;
};

export type MojibakeAnomalyKind = "mojibake" | "replacement" | "missing_glyph";

export type MojibakeAnomaly = {
  kind: MojibakeAnomalyKind;
  score: number;
  reason: string;
  replacementCount: number;
  puaCount: number;
  mojibakeHits: number;
};

export type BitmapFontGeometry = {
  format: "gbk" | "sjis" | "unknown";
  glyphCount: number;
  columns: number;
  rows: number;
  packed: boolean;
};

const decoders: Readonly<Record<ResolvedTextEncoding, TextDecoder>> = {
  utf8: new TextDecoder("utf-8", {fatal: false}),
  cp932: new TextDecoder("shift_jis", {fatal: false}),
  gbk: new TextDecoder("gbk", {fatal: false}),
  big5: new TextDecoder("big5", {fatal: false}),
};

/**
 * Pure-rare GBK/3 characters produced when CP932 punctuation (0x8140..0x817E),
 * Hiragana (0x829F..0x82F1), or Katakana (0x8340..0x8396) are decoded as GBK
 * or mis-indexed in a GBK bitmap font. None occur in GB2312, JIS X 0208 Level 1,
 * or everyday Big5 Traditional Chinese.
 */
const cp932AsGbkRareChars = new Set(
  "丂丄丅丆丏丒丗丠丣丩丮丯丱丳丵丷丼乀乁乂乄乆乊乑乕乚乛乢乣乤乥乧乨乪乫乬乭乮乯乲乴乵乶乷乸乹乺乻乼乽乿亁亃亄亅亇亊" +
  "偀偁偂偄偅偆偊偋偍偐偑偒偓偔偖偗偘偙偛偝偞偟偠偡偢偣偤偦偧偨偩偪偫偭偮偯偰偱偳偸偹偺偼" +
  "傁傂傃傄傆傇傉傊傋傌傎傏傐傒傓傔傕傖傗傚傛傜傝傞傟傠傡傤傦傪傫傽傿" +
  "僀僁僂僃僄僆僇僈僉僊僋僌僎僐僒僓僔僗僘僙僛僜僝僟僠僡僢僣僤僥僨僩僪僫僯僰僲僴僶僷僸僺僼僽僾僿" +
  "儁儃儅儈儊儌儍儎儏儐儑儓儔儕儖儗儙儚儛儜儝儞儠儢",
);

export function normalizeTextEncodingName(value: string | null | undefined): TextEncodingName | null {
  if (!value) {return null;}
  const lower = value.trim().toLowerCase();
  if (lower === "auto") {return "auto";}
  if (lower === "cp932" || lower === "sjis" || lower === "shift_jis" || lower === "shift-jis") {return "cp932";}
  if (lower === "gbk" || lower === "gb2312" || lower === "gb18030") {return "gbk";}
  if (lower === "big5" || lower === "cp950") {return "big5";}
  if (lower === "utf8" || lower === "utf-8") {return "utf8";}
  return null;
}

/** Reject RPN / VM bytecode or raw binary payloads from being treated as CJK text. */
export function isLikelyBinaryPayload(bytes: Uint8Array): boolean {
  if (bytes.length === 0) {return false;}
  let nulCount = 0;
  let controlCount = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (b === 0) {nulCount++; controlCount++;}
    else if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) {controlCount++;}
  }
  if (nulCount > 0 && (nulCount >= 2 || controlCount / bytes.length >= 0.1)) {return true;}
  return bytes.length >= 8 && controlCount / bytes.length >= 0.25;
}

function isSjisLead(b: number): boolean {
  return (b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xfc);
}

function utf8ContinuationCount(bytes: Uint8Array, pos: number, lead: number): number {
  const extra = lead >= 0xc2 && lead <= 0xdf ? 1 : (lead & 0xf0) === 0xe0 ? 2 : lead >= 0xf0 && lead <= 0xf4 ? 3 : 0;
  if (extra === 0 || pos + extra > bytes.length) {return 0;}
  for (let k = 0; k < extra; k++) {
    if ((bytes[pos + k]! & 0xc0) !== 0x80) {return 0;}
  }
  if (extra === 2 && ((lead === 0xe0 && bytes[pos]! < 0xa0) || (lead === 0xed && bytes[pos]! >= 0xa0))) {return 0;}
  return extra;
}

function scoreUtf8Bytes(samples: readonly Uint8Array[]): TextEncodingScore {
  let valid = true;
  let errors = 0;
  let multiByte = 0;
  let wideChars = 0;
  for (const bytes of samples) {
    for (let i = 0; i < bytes.length;) {
      const lead = bytes[i++]!;
      if (lead < 0x80) {continue;}
      const extra = utf8ContinuationCount(bytes, i, lead);
      if (extra === 0) {valid = false; errors++; continue;}
      i += extra;
      multiByte++;
      wideChars++;
    }
  }
  return {
    encoding: "utf8",
    valid,
    errors,
    hasMojibake: false,
    sjisKana: 0,
    sjisHalfwidthKana: 0,
    gbkHanzi: 0,
    gbkRare: 0,
    big5Common: 0,
    wideChars,
    utf8MultiByte: multiByte,
  };
}

function inspectDecodedSamples(encoding: ResolvedTextEncoding, samples: readonly Uint8Array[]): {
  errors: number;
  hasMojibake: boolean;
} {
  const decoder = decoders[encoding];
  let errors = 0;
  let hasMojibake = false;
  for (const bytes of samples) {
    const text = decoder.decode(bytes);
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 0xfffd) {errors++;}
    }
    if (!hasMojibake && detectMojibakeAnomalies(text) !== null) {hasMojibake = true;}
  }
  return {errors, hasMojibake};
}

function scoreCp932Bytes(samples: readonly Uint8Array[]): TextEncodingScore {
  let sjisKana = 0;
  let sjisHalfwidthKana = 0;
  let wideChars = 0;
  let structuralErrors = 0;
  for (const bytes of samples) {
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!;
      if (b < 0x80) {continue;}
      wideChars++;
      if (b >= 0xa1 && b <= 0xdf) {sjisHalfwidthKana++; continue;}
      if (isSjisLead(b) && i + 1 < bytes.length) {
        const t = bytes[i + 1]!;
        if (t >= 0x40 && t <= 0xfc && t !== 0x7f) {
          if ((b === 0x82 && t >= 0x9f && t <= 0xf1) || (b === 0x83 && t >= 0x40 && t <= 0x96)) {sjisKana++;}
          i++;
          continue;
        }
      }
      structuralErrors++;
    }
  }
  const decoded = inspectDecodedSamples("cp932", samples);
  const errors = Math.max(structuralErrors, decoded.errors);
  return {
    encoding: "cp932",
    valid: errors === 0,
    errors,
    hasMojibake: decoded.hasMojibake,
    sjisKana,
    sjisHalfwidthKana,
    gbkHanzi: 0,
    gbkRare: 0,
    big5Common: 0,
    wideChars,
    utf8MultiByte: 0,
  };
}

function scoreGbkBytes(samples: readonly Uint8Array[]): TextEncodingScore {
  let gbkHanzi = 0;
  let gbkRare = 0;
  let wideChars = 0;
  let structuralErrors = 0;
  for (const bytes of samples) {
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!;
      if (b < 0x80) {continue;}
      wideChars++;
      if (b >= 0x81 && b <= 0xfe && i + 1 < bytes.length) {
        const t = bytes[i + 1]!;
        if (t >= 0x40 && t <= 0xfe && t !== 0x7f) {
          if (b >= 0xb0 && b <= 0xf7 && t >= 0xa1 && t <= 0xfe) {gbkHanzi++;}
          else if (b <= 0xa0) {gbkRare++;}
          i++;
          continue;
        }
      }
      structuralErrors++;
    }
  }
  const decoded = inspectDecodedSamples("gbk", samples);
  const errors = Math.max(structuralErrors, decoded.errors);
  return {
    encoding: "gbk",
    valid: errors === 0,
    errors,
    hasMojibake: decoded.hasMojibake,
    sjisKana: 0,
    sjisHalfwidthKana: 0,
    gbkHanzi,
    gbkRare,
    big5Common: 0,
    wideChars,
    utf8MultiByte: 0,
  };
}

function scoreBig5Bytes(samples: readonly Uint8Array[]): TextEncodingScore {
  let big5Common = 0;
  let big5LowTrail = 0;
  let wideChars = 0;
  let structuralErrors = 0;
  for (const bytes of samples) {
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!;
      if (b < 0x80) {continue;}
      wideChars++;
      if (b >= 0x81 && b <= 0xfe && i + 1 < bytes.length) {
        const t = bytes[i + 1]!;
        if ((t >= 0x40 && t <= 0x7e) || (t >= 0xa1 && t <= 0xfe)) {
          if (b >= 0xa4 && b <= 0xc6) {
            big5Common++;
            if (t <= 0x7e) {big5LowTrail++;}
          }
          i++;
          continue;
        }
      }
      structuralErrors++;
    }
  }
  const decoded = inspectDecodedSamples("big5", samples);
  const errors = Math.max(structuralErrors, decoded.errors);
  return {
    encoding: "big5",
    valid: errors === 0,
    errors,
    hasMojibake: decoded.hasMojibake,
    sjisKana: 0,
    sjisHalfwidthKana: 0,
    gbkHanzi: 0,
    gbkRare: 0,
    big5Common: big5Common + big5LowTrail,
    wideChars,
    utf8MultiByte: 0,
  };
}

function countMojibakeTextSignals(text: string): {
  replacementCount: number;
  puaCount: number;
  cjkCount: number;
  kanaCount: number;
  halfwidthKanaCount: number;
  halfwidthTransitions: number;
  rareHits: number;
} {
  let replacementCount = 0;
  let puaCount = 0;
  let cjkCount = 0;
  let kanaCount = 0;
  let halfwidthKanaCount = 0;
  let halfwidthTransitions = 0;
  let rareHits = 0;
  let prevKind: "other" | "hwk" | "cjk" = "other";

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0xfffd) {replacementCount++; prevKind = "other"; continue;}
    if (code >= 0xe000 && code <= 0xf8ff) {puaCount++; prevKind = "other"; continue;}
    if (code >= 0xff61 && code <= 0xff9f) {
      halfwidthKanaCount++;
      if (prevKind === "cjk") {halfwidthTransitions++;}
      prevKind = "hwk";
      continue;
    }
    if ((code >= 0x3040 && code <= 0x309f) || (code >= 0x30a0 && code <= 0x30ff)) {
      kanaCount++;
      prevKind = "other";
      continue;
    }
    if (code >= 0x4e00 && code <= 0x9fff) {
      cjkCount++;
      if (prevKind === "hwk") {halfwidthTransitions++;}
      if (cp932AsGbkRareChars.has(text[i]!)) {rareHits++;}
      prevKind = "cjk";
      continue;
    }
    prevKind = "other";
  }
  return {replacementCount, puaCount, cjkCount, kanaCount, halfwidthKanaCount, halfwidthTransitions, rareHits};
}

/** Detect replacement characters, PUA corruption, CP932-as-GBK rare clusters, and GBK-as-CP932 mojibake. */
export function detectMojibakeAnomalies(text: string): MojibakeAnomaly | null {
  if (!text) {return null;}
  const stats = countMojibakeTextSignals(text);
  if (stats.replacementCount > 0) {
    return {
      kind: "replacement",
      score: 1,
      reason: "replacement_char",
      replacementCount: stats.replacementCount,
      puaCount: stats.puaCount,
      mojibakeHits: stats.rareHits,
    };
  }
  if (text.includes("锟斤拷")) {
    return {
      kind: "mojibake",
      score: 1,
      reason: "utf8_replacement_as_gbk",
      replacementCount: 0,
      puaCount: stats.puaCount,
      mojibakeHits: 3,
    };
  }
  if (stats.puaCount > 0 && (stats.cjkCount + stats.halfwidthKanaCount >= 2 || stats.puaCount >= 2)) {
    return {
      kind: "mojibake",
      score: 0.95,
      reason: "pua_mojibake_cluster",
      replacementCount: 0,
      puaCount: stats.puaCount,
      mojibakeHits: stats.puaCount,
    };
  }
  if (stats.kanaCount === 0 && stats.cjkCount > 0) {
    const ratio = stats.rareHits / stats.cjkCount;
    if ((stats.rareHits >= 3 && ratio >= 0.25) || (stats.rareHits >= 2 && stats.cjkCount <= 6 && ratio >= 0.4)) {
      return {
        kind: "mojibake",
        score: Math.min(1, Math.round((0.5 + ratio) * 100) / 100),
        reason: "cp932_as_gbk_cluster",
        replacementCount: 0,
        puaCount: 0,
        mojibakeHits: stats.rareHits,
      };
    }
  }
  if (stats.halfwidthKanaCount >= 4 && stats.cjkCount >= 2 && stats.halfwidthTransitions >= 3) {
    return {
      kind: "mojibake",
      score: 0.9,
      reason: "gbk_as_cp932_halfwidth_cluster",
      replacementCount: 0,
      puaCount: 0,
      mojibakeHits: stats.halfwidthTransitions,
    };
  }
  return null;
}

function isCleanScore(score: TextEncodingScore): boolean {
  return score.valid && !score.hasMojibake;
}

function isSjisHalfwidthDominant(cp932: TextEncodingScore, gbk: TextEncodingScore): boolean {
  return isCleanScore(cp932) && cp932.sjisHalfwidthKana >= 4 && (!isCleanScore(gbk) || gbk.gbkRare > 0);
}

function pickDetectedEncoding(
  scores: Record<ResolvedTextEncoding, TextEncodingScore>,
  fallback: ResolvedTextEncoding,
): {encoding: ResolvedTextEncoding; reason: string} {
  const {utf8, cp932, gbk, big5} = scores;
  if (utf8.valid && utf8.utf8MultiByte > 0) {return {encoding: "utf8", reason: "valid_utf8_multibyte"};}
  if (isCleanScore(cp932) && cp932.sjisKana >= 2 && cp932.sjisKana >= gbk.gbkHanzi) {
    return {encoding: "cp932", reason: "cp932_kana_dominant"};
  }
  if (isCleanScore(big5) && big5.big5Common > gbk.gbkHanzi && big5.errors <= gbk.errors) {
    return {encoding: "big5", reason: "big5_common_dominant"};
  }
  if (isSjisHalfwidthDominant(cp932, gbk)) {
    return {encoding: "cp932", reason: "cp932_halfwidth_kana"};
  }
  if (isCleanScore(gbk) && gbk.gbkHanzi > 0 && (!isCleanScore(cp932) || gbk.gbkHanzi > cp932.sjisKana)) {
    return {encoding: "gbk", reason: "gbk_hanzi_dominant"};
  }
  if (isCleanScore(cp932)) {return {encoding: "cp932", reason: "valid_cp932"};}
  if (isCleanScore(gbk)) {return {encoding: "gbk", reason: "valid_gbk"};}
  if (isCleanScore(big5)) {return {encoding: "big5", reason: "valid_big5"};}
  return pickLowestErrorEncoding(scores, fallback);
}

function pickLowestErrorEncoding(
  scores: Record<ResolvedTextEncoding, TextEncodingScore>,
  fallback: ResolvedTextEncoding,
): {encoding: ResolvedTextEncoding; reason: string} {
  if (scores.gbk.errors < scores.cp932.errors && scores.gbk.errors <= scores.big5.errors) {
    return {encoding: "gbk", reason: "lowest_error_gbk"};
  }
  if (scores.big5.errors < scores.cp932.errors) {return {encoding: "big5", reason: "lowest_error_big5"};}
  return {encoding: fallback, reason: "fallback"};
}

/** Detect the dominant encoding of one or more raw byte buffers. */
export function detectTextEncoding(
  input: Uint8Array | readonly Uint8Array[],
  options: {preferUtf8?: boolean; fallback?: ResolvedTextEncoding} = {},
): TextEncodingDetection {
  const samples = input instanceof Uint8Array ? [input] : input;
  const fallback = options.fallback ?? "cp932";
  const scores: Record<ResolvedTextEncoding, TextEncodingScore> = {
    utf8: scoreUtf8Bytes(samples),
    cp932: scoreCp932Bytes(samples),
    gbk: scoreGbkBytes(samples),
    big5: scoreBig5Bytes(samples),
  };
  if (samples.length > 0 && samples.every(isLikelyBinaryPayload)) {
    return {encoding: fallback, reason: "binary_payload", isBinary: true, scores};
  }
  if (scores.utf8.wideChars === 0 && scores.cp932.wideChars === 0) {
    return {encoding: options.preferUtf8 ? "utf8" : fallback, reason: "ascii_only", isBinary: false, scores};
  }
  const picked = pickDetectedEncoding(scores, fallback);
  return {...picked, isBinary: false, scores};
}

function decodeGbkCorpusText(bytes: Uint8Array, detected: TextEncodingDetection): {text: string; encoding: ResolvedTextEncoding} {
  const {cp932, gbk} = detected.scores;
  const sjisDominated = (cp932.sjisKana >= 2 && cp932.sjisKana > gbk.gbkHanzi) || isSjisHalfwidthDominant(cp932, gbk);
  const preferGbk = isCleanScore(gbk) && !sjisDominated && (!isCleanScore(cp932) || (gbk.gbkHanzi >= 2 && cp932.sjisKana === 0));
  if (preferGbk) {
    return {text: decoders.gbk.decode(bytes), encoding: "gbk"};
  }
  return {text: decoders.cp932.decode(bytes), encoding: "cp932"};
}

/** Decode a raw byte string with explicit overrides, mixed-archive CP932/GBK/UTF-8 safety, and archive-lookup decoupling. */
export function decodeMixedText(
  bytes: Uint8Array,
  options: {
    mode?: TextEncodingName;
    corpusEncoding?: ResolvedTextEncoding;
    purpose?: "display" | "archive_lookup";
  } = {},
): {text: string; encoding: ResolvedTextEncoding} {
  const mode = options.mode ?? "auto";
  if (mode !== "auto") {return {text: decoders[mode].decode(bytes), encoding: mode};}
  const detected = detectTextEncoding(bytes);
  const isStrictUtf8 = detected.scores.utf8.valid && detected.scores.utf8.utf8MultiByte > 0;
  if (options.purpose === "archive_lookup") {
    const enc: ResolvedTextEncoding = isStrictUtf8 ? "utf8" : "cp932";
    return {text: decoders[enc].decode(bytes), encoding: enc};
  }
  if (isStrictUtf8) {return {text: decoders.utf8.decode(bytes), encoding: "utf8"};}
  if (options.corpusEncoding === "gbk") {return decodeGbkCorpusText(bytes, detected);}
  const resolved = options.corpusEncoding && detected.reason === "ascii_only"
    ? options.corpusEncoding
    : detected.encoding;
  return {text: decoders[resolved].decode(bytes), encoding: resolved};
}

/** Detect the legacy encoding of unmarked non-UTF-8 ZIP member filenames across an archive. */
export function detectArchiveFilenameEncoding(entries: readonly Uint8Array[]): TextEncodingDetection {
  const nonAscii = entries.filter(bytes => bytes.some(b => b >= 0x80));
  if (nonAscii.length === 0) {
    return detectTextEncoding(entries, {preferUtf8: true, fallback: "utf8"});
  }
  return detectTextEncoding(nonAscii, {fallback: "gbk"});
}

/** Decode unmarked non-UTF-8 ZIP member filenames using archive-level encoding disambiguation. */
export function decodeArchiveFilenames(entries: readonly Uint8Array[]): {
  encoding: ResolvedTextEncoding;
  reason: string;
  names: string[];
} {
  const detected = detectArchiveFilenameEncoding(entries);
  const decoder = decoders[detected.encoding];
  return {
    encoding: detected.encoding,
    reason: detected.reason,
    names: entries.map(bytes => decoder.decode(bytes)),
  };
}

/** Classify NeXAS proprietary `.fnt` bitmap font glyph table geometry (plain SJIS 48x189 vs plain/packed GBK 127x191). */
export function classifyBitmapFontGeometry(glyphCount: number): BitmapFontGeometry {
  if (glyphCount === 24_257) {
    return {format: "gbk", glyphCount, columns: 191, rows: 127, packed: false};
  }
  if (glyphCount === 24_225) {
    return {format: "gbk", glyphCount, columns: 191, rows: 127, packed: true};
  }
  if (glyphCount === 9_072) {
    return {format: "sjis", glyphCount, columns: 189, rows: 48, packed: false};
  }
  return {format: "unknown", glyphCount, columns: 0, rows: 0, packed: false};
}
