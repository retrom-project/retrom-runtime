export const PRINTF_SPECIFIER_PATTERN = /%[-+0-9.]*[dfsxXt]/gu;
export const POSITIONAL_PLACEHOLDER_PATTERN = /%(?:[1-9](?![0-9]|[-+0-9.]*[dfsxXt])|[SVUO])/gu;

const fullwidthPrintfPattern = /[%％][-+0-9.－＋０-９．]*[dfsxXtｄｆｓｘＸｔ]/gu;
const fullwidthPositionalPattern = /[%％](?:[1-9１-９](?![0-9０-９]|[-+0-9.－＋０-９．]*[dfsxXtｄｆｓｘＸｔ])|[SVUOＳＶＵＯ])/gu;
const angleTagPattern = /[＜<]\s*([^＞>]{1,240})\s*[＞>]/gu;
const bracketTagPattern = /[［[]\s*([^］\]]{1,128})\s*[］\]]/gu;
const wolfRubyPattern = /\\r\[[^\]\r\n]+\]/gu;
const wolfRubyBasePattern = /\\r\[([^,\]\r\n]*)(?:,[^\]\r\n]*)?\]/gu;
const nexasRubyExactPattern = /^@r[^@\r\n]+@[^@\r\n]+@$/u;
const nexasRubyBasePattern = /@r([^@\r\n]+)@[^@\r\n]+@/gu;
const nexasEmailTailPattern = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/u;
const nexasEmailLeadPattern = /[A-Za-z0-9._+-]/u;
const nexasSimpleFlagChars = new Set(["n", "p", "k", "a", "e", "c", "l", "d"]);
const nexasFixedDigitCounts: Readonly<Record<string, number>> = {s: 4, w: 4, t: 4, o: 3, f: 2, m: 2, i: 2};
const nexasAsciiTagPattern = /^@(?:@|[A-Za-z0-9_-]+)$/u;
const rubyMarkupPattern = /<\/?r(?:[^a-zA-Z>][^>]*)?>|\[ruby\b[^\]]*\]|\\r\[[^\]\r\n]+\]/giu;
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

export function positionalPlaceholders(text: string): string[] {
  return [...text.matchAll(POSITIONAL_PLACEHOLDER_PATTERN)].map(match => match[0]);
}

export function samePlaceholderMultiset(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {return false;}
  if (left.length === 0) {return true;}
  const counts = new Map<string, number>();
  for (const item of left) {counts.set(item, (counts.get(item) ?? 0) + 1);}
  for (const item of right) {
    const remaining = counts.get(item);
    if (!remaining) {return false;}
    if (remaining === 1) {counts.delete(item);}
    else {counts.set(item, remaining - 1);}
  }
  return counts.size === 0;
}

const protectedTagPatterns: readonly RegExp[] = [
  /<\/?(?:br|hr|s\d*|ruby|rt|rb|font|color|size|b|i|u|strike|align|indent|img)(?:\s[^<>]{0,120})?\/?>/giu,
  /<\/?(?:voice|pre|span|value|wait)(?:\s[^<>]{0,240})?\/?>/giu,
  /<waittime=[^<>]{1,64}>/giu,
  /<(?:k|p|\?)>/giu,
  /<(?:[LCR]|TITLE_PLUS|TITLE|SOFT)>/gu,
  /\[\/?(?:r|l|p|cm|er|ct|resetfont|endfont|endruby|endlink|endindent|endstyle|graph|ruby|font|color|size|style|emb|link|ch|delay|nowait|endnowait|wait|wt)(?:[\s=][^[\]]{0,160})?\]/giu,
  /\{\/?(?:i|b|u|s|p|w|nw|fast|plain|color|size|font|alpha|cps|k|space|vspace|rb|rt|\d+)(?:=[^{}]{0,64})?\}/giu,
  /\\(?:cself|self|sysS|sys|udb|cdb|sdb|xyN|xy|v[1-9]?|s[1-9]?|font|isize|imgS?|iS?|space|mx|my|ax|ay|cE|wE|cS|cR|at|sp|m|-|w|f\+?)\[(?:\[[^\]\r\n]{1,64}\]|[^[\]\r\n]){1,128}\]/gu,
  /\\(?:V|N|P|C|I|S|F|PX|PY|FS|AF|PF)\[\d+\]|\\n<[^>\r\n]{1,64}>/giu,
  /\\(?:A[+-]|sh[+-]|[EeN])/gu,
  /\\(?:fll|fss|fn|fl|fs|fr\d*;?|f[+-]?\d+;?|c[drs]?(?:0x[\da-f]+|\d+)?;?|p[lcr]|wf?\d+;?|wr|wc|ws|x\d+;?|y\d+;?|id\d+(?::\d+)?;?|z[^;]{0,32};|\$\d+;)/gu,
  /\\(?:G|\$|\.|\||!|>|<|\^|\{|\})/giu,
  /\\(?:@|n|r|t|s)/gu,
  /^@\d+(?=\r?\n)/gmu,
  /!(?:sd|[swd]\d+)/gu,
  /#[0-9a-fA-F]{6}\b/gu,
];

type SpanRange = {start: number; end: number};

function overlapsAny(occupied: readonly SpanRange[], start: number, end: number): boolean {
  return occupied.some(span => start < span.end && end > span.start);
}

function isAsciiDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= "0" && ch <= "9";
}

function isAsciiIdentChar(ch: string | undefined): boolean {
  if (ch === undefined) {return false;}
  return (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9") || ch === "_";
}

function hasExactDigits(text: string, start: number, count: number): boolean {
  if (start + count > text.length) {return false;}
  for (let i = 0; i < count; i++) {
    if (!isAsciiDigit(text[start + i])) {return false;}
  }
  return true;
}

function matchNexasRubyEnd(text: string, pos: number): number {
  const mid = text.indexOf("@", pos + 2);
  if (mid <= pos + 2) {return 0;}
  const end = text.indexOf("@", mid + 1);
  if (end <= mid + 1) {return 0;}
  const inner = text.slice(pos + 2, end);
  return inner.includes("\n") || inner.includes("\r") ? 0 : end + 1 - pos;
}

function matchNexasVariableTag(text: string, pos: number, cmd: string): number {
  if (cmd === "v" || cmd === "V") {
    let p = pos + 2;
    while (p < text.length && p - (pos + 2) < 24 && isAsciiIdentChar(text[p])) {p++;}
    return p > pos + 2 ? p - pos : 0;
  }
  if (cmd === "h" || cmd === "H") {
    let p = pos + 2;
    while (p < text.length && isAsciiIdentChar(text[p])) {p++;}
    return p - pos;
  }
  if (cmd === "b") {
    let p = pos + 2;
    const hasSign = text[p] === "-";
    if (hasSign) {p++;}
    const start = p;
    while (p < text.length && isAsciiDigit(text[p])) {p++;}
    return p > start ? p - pos : 2;
  }
  return 0;
}

function matchNexasControlLength(text: string, pos: number): number {
  if (pos + 1 >= text.length || text[pos] !== "@") {return 0;}
  if (pos > 0 && nexasEmailLeadPattern.test(text[pos - 1]!) && nexasEmailTailPattern.test(text.slice(pos + 1))) {
    return 0;
  }
  const cmd = text[pos + 1]!;
  if (cmd === "r") {return matchNexasRubyEnd(text, pos);}
  if (cmd === "@" || nexasSimpleFlagChars.has(cmd)) {return 2;}
  const digits = nexasFixedDigitCounts[cmd];
  if (digits !== undefined) {return hasExactDigits(text, pos + 2, digits) ? 2 + digits : 0;}
  if (cmd === "g") {
    if (hasExactDigits(text, pos + 2, 2)) {return 4;}
    return pos + 2 < text.length && text.charCodeAt(pos + 2) >= 0x80 ? 3 : 0;
  }
  return matchNexasVariableTag(text, pos, cmd);
}

function scanNexasProtectedSpans(text: string, occupied: SpanRange[]): Array<SpanRange & {raw: string}> {
  const results: Array<SpanRange & {raw: string}> = [];
  let pos = 0;
  while (pos < text.length) {
    if (text[pos] !== "@") {pos++; continue;}
    const len = matchNexasControlLength(text, pos);
    if (len <= 0) {pos++; continue;}
    const end = pos + len;
    if (!overlapsAny(occupied, pos, end)) {
      occupied.push({start: pos, end});
      results.push({start: pos, end, raw: text.slice(pos, end)});
    }
    pos = end;
  }
  return results;
}

/**
 * Automatically infer common VN/RPG engine formatting/control tags (HTML-like,
 * KAG/Tyrano `[...]`, Ren'Py `{...}`, RPG Maker / WOLF / BGI `\...`, and
 * NeXAS `@...` codes when `engine === "nexas"`) from external tool exports
 * that do not carry a pre-tagged metadata sidecar.
 */
export function detectProtectedTags(text: string, engine?: string): string[] {
  const occupied: SpanRange[] = [];
  for (const match of text.matchAll(wolfRubyPattern)) {
    if (match.index !== undefined && match[0].length > 0) {
      occupied.push({start: match.index, end: match.index + match[0].length});
    }
  }
  const accepted: Array<SpanRange & {raw: string}> = engine === "nexas"
    ? scanNexasProtectedSpans(text, occupied)
    : [];
  for (const pattern of protectedTagPatterns) {
    for (const match of text.matchAll(pattern)) {
      const raw = match[0];
      const start = match.index;
      if (start === undefined || !raw.length) {continue;}
      const end = start + raw.length;
      if (overlapsAny(occupied, start, end)) {continue;}
      occupied.push({start, end});
      accepted.push({start, end, raw});
    }
  }
  accepted.sort((a, b) => a.start - b.start);
  return [...new Set(accepted.map(item => item.raw))];
}

/**
 * Returns true when text contains no translatable letters/ideographs once
 * protected tags, ruby markup, and format/positional placeholders are removed
 * (e.g. `……`, `！？`, `――`, `「……。」`, `100%`, `%d`, or `%1`).
 */
export function isPureSymbolOrNumber(text: string, tags?: readonly string[]): boolean {
  let stripped = text.replace(nexasRubyBasePattern, "$1");
  if (tags?.length) {
    for (const tag of [...tags].sort((a, b) => b.length - a.length)) {
      if (tag.length > 0 && !nexasRubyExactPattern.test(tag)) {stripped = stripped.split(tag).join("");}
    }
  }
  stripped = stripped
    .replace(wolfRubyBasePattern, "$1")
    .replace(rubyMarkupPattern, "")
    .replace(PRINTF_SPECIFIER_PATTERN, "")
    .replace(POSITIONAL_PLACEHOLDER_PATTERN, "");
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
  for (const placeholder of positionalPlaceholders(original)) {candidates.add(placeholder);}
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
  if (nexasAsciiTagPattern.test(tag)) {
    const charClasses = [...tag]
      .map(ch => `[${escapeRegExp(ch)}${escapeRegExp(String.fromCharCode(ch.charCodeAt(0) + 0xfee0))}]`)
      .join("");
    return text.replace(new RegExp(charClasses, "gu"), tag);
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
    const repairedPrintf = text.replace(fullwidthPrintfPattern, match => toHalfwidthAscii(match));
    if (repairedPrintf !== text) {
      text = repairedPrintf;
      autoFixed = true;
    }
  }
  if (positionalPlaceholders(original).length > 0) {
    const repairedPositional = text.replace(fullwidthPositionalPattern, match => toHalfwidthAscii(match));
    if (repairedPositional !== text) {
      text = repairedPositional;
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
      (tag === "\\n" || tag === "[r]" || tag === "@n") && countOccurrences(text, "\n") === expected) {
      text = text.replace(/\r?\n/gu, tag);
      autoFixed = true;
    }
  }

  return {text, autoFixed};
}
