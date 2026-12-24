export const PRINTF_SPECIFIER_PATTERN = /%[-+0-9.]*[dfsxXt]/gu;

const fullwidthPrintfPattern = /[%％][-+0-9.－＋０-９．]*[dfsxXtｄｆｓｘＸｔ]/gu;
const angleTagPattern = /[＜<]\s*([^＞>]{1,64})\s*[＞>]/gu;
const bracketTagPattern = /[［[]\s*([^］\]]{1,128})\s*[］\]]/gu;
const rubyMarkupPattern = /<\/?r(?:[^a-zA-Z>][^>]*)?>|\[ruby\b[^\]]*\]/giu;
const unicodeLetterPattern = /\p{L}/u;

export type TokenOccurrence = {
  index: number;
  token: string;
  raw: string;
};

export function countOccurrences(haystack: string, needle: string): number {
  if (!needle.length) {return 0;}
  let count = 0;
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, pos);
    if (found < 0) {break;}
    count++;
    pos = found + needle.length;
  }
  return count;
}

export function printfSpecifiers(text: string): string[] {
  return [...text.matchAll(PRINTF_SPECIFIER_PATTERN)].map(match => match[0]);
}

const protectedTagPatterns: readonly RegExp[] = [
  /<\/?(?:br|hr|s\d*|ruby|rt|rb|font|color|size|b|i|u|strike|align|indent|img)(?:\s[^<>]{0,120})?\/?>/giu,
  /\[\/?(?:r|l|p|cm|er|ct|resetfont|endfont|endruby|endlink|endindent|endstyle|graph|ruby|font|color|size|style|emb|link|ch|delay|nowait|endnowait|wait|wt)(?:[\s=][^[\]]{0,160})?\]/giu,
  /\{\/?(?:i|b|u|s|p|w|nw|fast|plain|color|size|font|alpha|cps|k|space|vspace|rb|rt|\d+)(?:=[^{}]{0,64})?\}/giu,
  /\\(?:@|n|r|t|s|fn|fl|fll|fs|fss|fr\d*;?|f[+-]?\d+;?|c[drs]?(?:0x[\da-f]+|\d+)?;?|p[lcr]|wf?\d+;?|wr|wc|ws|x\d+;?|y\d+;?|id\d+(?::\d+)?;?|z[^;]{0,32};|\$\d+;|c\[\d+\]|v\[\d+\]|n\[\d+\]|p\[\d+\]|i\[\d+\]|f\[\d+\]|g|\$|\.|\||!|>|<|\^|\{|\})/gu,
  /!(?:sd|[swd]\d+)/gu,
  /#[0-9a-fA-F]{6}\b/gu,
];

/**
 * Automatically infer common VN engine formatting/control tags (HTML-like,
 * KAG/Tyrano `[...]`, Ren'Py `{...}`, RPG Maker / BGI `\...`) from external
 * tool exports that do not carry a pre-tagged metadata sidecar.
 */
export function detectProtectedTags(text: string): string[] {
  const found = new Set<string>();
  for (const pattern of protectedTagPatterns) {
    for (const match of text.matchAll(pattern)) {
      if (match[0].length > 0) {found.add(match[0]);}
    }
  }
  return [...found];
}

/**
 * Returns true when text contains no translatable letters/ideographs once
 * protected tags, ruby markup, and printf specifiers are removed (e.g. `……`,
 * `！？`, `――`, `「……。」`, `100%`, or bare `%d`).
 */
export function isPureSymbolOrNumber(text: string, tags?: readonly string[]): boolean {
  let stripped = text;
  if (tags?.length) {
    for (const tag of [...tags].sort((a, b) => b.length - a.length)) {
      if (tag.length > 0) {stripped = stripped.split(tag).join("");}
    }
  }
  stripped = stripped.replace(rubyMarkupPattern, "").replace(PRINTF_SPECIFIER_PATTERN, "");
  return !unicodeLetterPattern.test(stripped);
}

function toHalfwidthAscii(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (code === 0x3000) {
      out += " ";
    } else {
      out += ch;
    }
  }
  return out;
}

function collectOrderedProtectedSpans(
  original: string,
  tags?: readonly string[],
): Array<{start: number; end: number; raw: string}> {
  const candidates = new Set<string>();
  for (const spec of printfSpecifiers(original)) {candidates.add(spec);}
  for (const tag of tags ?? []) {
    if (tag.length > 0) {candidates.add(tag);}
  }
  if (candidates.size === 0) {return [];}
  const orderedCandidates = [...candidates].sort((a, b) => b.length - a.length);
  const spans: Array<{start: number; end: number; raw: string}> = [];
  let pos = 0;
  while (pos < original.length) {
    let matched: string | null = null;
    for (const candidate of orderedCandidates) {
      if (original.startsWith(candidate, pos)) {
        matched = candidate;
        break;
      }
    }
    if (matched) {
      spans.push({start: pos, end: pos + matched.length, raw: matched});
      pos += matched.length;
    } else {
      pos++;
    }
  }
  return spans;
}

/**
 * Replace every protected tag and printf specifier left-to-right with compact
 * neutral tokens `⟦T1⟧`, `⟦T2⟧`, ... to prevent LLMs from translating or
 * deleting complex inline markup.
 */
export function tokenizeProtectedText(
  original: string,
  tags?: readonly string[],
): {tokenized: string; tokens: TokenOccurrence[]; tokenMap: Record<string, string>} {
  const spans = collectOrderedProtectedSpans(original, tags);
  if (spans.length === 0) {
    return {tokenized: original, tokens: [], tokenMap: {}};
  }
  const tokens: TokenOccurrence[] = [];
  const tokenMap: Record<string, string> = {};
  let tokenized = "";
  let cursor = 0;
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i]!;
    const index = i + 1;
    const token = `⟦T${index}⟧`;
    tokenized += original.slice(cursor, span.start) + token;
    cursor = span.end;
    tokens.push({index, token, raw: span.raw});
    tokenMap[token] = span.raw;
  }
  tokenized += original.slice(cursor);
  return {tokenized, tokens, tokenMap};
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function fuzzyTokenPatterns(index: number): RegExp[] {
  const digits = String(index)
    .split("")
    .map(ch => `[${ch}${String.fromCharCode(ch.charCodeAt(0) + 0xfee0)}]`)
    .join("");
  const t = "[TtＴｔ]";
  return [
    new RegExp(`⟦\\s*${t}\\s*${digits}\\s*⟧`, "gu"),
    new RegExp(`\\[\\[\\s*${t}\\s*${digits}\\s*\\]\\]`, "gu"),
    new RegExp(`【\\s*${t}\\s*${digits}\\s*】`, "gu"),
    new RegExp(`\\{\\{\\s*${t}\\s*${digits}\\s*\\}\\}`, "gu"),
    new RegExp(`\\[\\s*${t}\\s*${digits}\\s*\\]`, "gu"),
    new RegExp(`<\\s*${t}\\s*${digits}\\s*>`, "gu"),
  ];
}

/**
 * Restore `⟦T1⟧`..`⟦TN⟧` tokens (including minor LLM bracket/fullwidth drift)
 * back to their exact original protected tags and printf specifiers.
 */
export function detokenizeProtectedText(
  original: string,
  tags: readonly string[] | undefined,
  translation: string,
): {text: string; detokenized: boolean; fuzzyFixed: boolean} {
  const {tokens} = tokenizeProtectedText(original, tags);
  if (tokens.length === 0) {
    return {text: translation, detokenized: false, fuzzyFixed: false};
  }
  let text = translation;
  let detokenized = false;
  let fuzzyFixed = false;
  const restored = new Set<number>();

  for (const item of tokens) {
    if (text.includes(item.token)) {
      text = text.split(item.token).join(item.raw);
      detokenized = true;
      restored.add(item.index);
    }
  }
  for (const item of tokens) {
    if (restored.has(item.index)) {continue;}
    const expectedCount = countOccurrences(original, item.raw);
    if (countOccurrences(text, item.raw) >= expectedCount) {continue;}
    for (const pattern of fuzzyTokenPatterns(item.index)) {
      if (pattern.test(original)) {continue;}
      pattern.lastIndex = 0;
      if (pattern.test(text)) {
        pattern.lastIndex = 0;
        text = text.replace(pattern, () => item.raw);
        detokenized = true;
        fuzzyFixed = true;
        restored.add(item.index);
        break;
      }
    }
  }
  return {text, detokenized, fuzzyFixed};
}

function normalizeTagVariant(text: string, tag: string, expected: number): string {
  if (countOccurrences(text, tag) >= expected) {return text;}
  const canonical = tag.toLowerCase();
  if (tag.startsWith("<") && tag.endsWith(">")) {
    return text.replace(angleTagPattern, (full, inner: string) => {
      const normalized = `<${toHalfwidthAscii(inner).trim()}>`;
      return normalized.toLowerCase() === canonical ? tag : full;
    });
  }
  if (tag.startsWith("[") && tag.endsWith("]")) {
    return text.replace(bracketTagPattern, (full, inner: string) => {
      const normalized = `[${toHalfwidthAscii(inner).trim()}]`;
      return normalized.toLowerCase() === canonical ? tag : full;
    });
  }
  if (tag === "\\n" || tag === "\\r") {
    const letter = tag[1]!;
    const fullwidthSlash = new RegExp(`[＼\\\\]\\s*[${letter}${letter.toUpperCase()}${String.fromCharCode(letter.charCodeAt(0) + 0xfee0)}${String.fromCharCode(letter.toUpperCase().charCodeAt(0) + 0xfee0)}]`, "gu");
    return text.replace(fullwidthSlash, tag);
  }
  return text.replace(new RegExp(escapeRegExp(tag), "giu"), tag);
}

/**
 * Unambiguously repair safe LLM formatting slips (fullwidth `%d`, fullwidth or
 * uppercased `<br>`/`[r]`, raw newline replacing literal `\n` or `[r]` when
 * counts match exactly) while leaving genuinely broken translations untouched
 * so the strict safety gate can reject them.
 */
export function autoRepairTranslation(
  original: string,
  tags: readonly string[] | undefined,
  translation: string,
): {text: string; autoFixed: boolean} {
  let text = translation;
  let autoFixed = false;

  if (printfSpecifiers(original).length > 0) {
    const repairedPrintf = text.replace(fullwidthPrintfPattern, match => {
      const normalized = toHalfwidthAscii(match);
      return normalized;
    });
    if (repairedPrintf !== text) {
      text = repairedPrintf;
      autoFixed = true;
    }
  }

  for (const tag of tags ?? []) {
    const expected = countOccurrences(original, tag);
    if (expected === 0 || countOccurrences(text, tag) === expected) {continue;}
    const next = normalizeTagVariant(text, tag, expected);
    if (next !== text) {
      text = next;
      autoFixed = true;
    }
    if (countOccurrences(text, tag) === 0 && !original.includes("\n") &&
      (tag === "\\n" || tag === "[r]") && countOccurrences(text, "\n") === expected) {
      text = text.replace(/\r?\n/gu, tag);
      autoFixed = true;
    }
  }

  return {text, autoFixed};
}
