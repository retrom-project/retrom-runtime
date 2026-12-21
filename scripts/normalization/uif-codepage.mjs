const CODEPAGE_ENTRIES = 65536;
export const UIF_CODEPAGE_BYTES = CODEPAGE_ENTRIES * 2;
const MAX_UIF_CONFIG_BYTES = 1024 * 1024;

let cachedCp932Base = null;

function isBmpNonSurrogate(cp) {
  return cp > 0 && cp <= 0xffff && (cp < 0xd800 || cp > 0xdfff);
}

function getCp932BaseTable() {
  if (cachedCp932Base) {return cachedCp932Base;}
  const table = new Uint16Array(CODEPAGE_ENTRIES);
  const decoder = new TextDecoder("shift-jis", {fatal: true});
  for (let b = 0; b < 128; b++) {table[b] = b;}
  const one = new Uint8Array(1);
  for (let b = 0x80; b <= 0xff; b++) {
    one[0] = b;
    try {
      const text = decoder.decode(one);
      if (text.length === 1 && isBmpNonSurrogate(text.charCodeAt(0))) {
        table[b] = text.charCodeAt(0);
      }
    } catch { /* unmapped single byte */ }
  }
  const two = new Uint8Array(2);
  for (let lead = 0x81; lead <= 0xfc; lead++) {
    if (lead > 0x9f && lead < 0xe0) {continue;}
    two[0] = lead;
    for (let trail = 0x40; trail <= 0xfc; trail++) {
      if (trail === 0x7f) {continue;}
      two[1] = trail;
      try {
        const text = decoder.decode(two);
        if (text.length === 1 && isBmpNonSurrogate(text.charCodeAt(0))) {
          table[(lead << 8) | trail] = text.charCodeAt(0);
        }
      } catch { /* unmapped lead/trail pair */ }
    }
  }
  cachedCp932Base = table;
  return table;
}

/**
 * Parse a UIF `uif_config.json` payload and extract enabled character
 * substitutions (`source_characters` -> `target_characters`).
 */
export function parseUifCharacterSubstitution(bytes) {
  if (!bytes || bytes.length === 0 || bytes.length > MAX_UIF_CONFIG_BYTES) {return null;}
  let text;
  try {text = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes);} catch {return null;}
  let parsed;
  try {parsed = JSON.parse(text);} catch {return null;}
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {return null;}
  const sub = parsed.character_substitution;
  if (!sub || typeof sub !== "object" || sub.enable !== true) {return null;}
  if (typeof sub.source_characters !== "string" || typeof sub.target_characters !== "string") {return null;}
  const sources = [...sub.source_characters];
  const targets = [...sub.target_characters];
  if (!sources.length || sources.length !== targets.length) {return null;}
  return {sources, targets};
}

/**
 * Build a 131,072-byte (65,536 little-endian uint16 BMP code unit) CP932
 * codepage table with UIF character substitutions applied.
 * Guarantees ASCII (< 128) identity and zero UTF-16 surrogate entries.
 */
export function buildCp932CodepageTable(sources, targets) {
  const table = new Uint16Array(getCp932BaseTable());
  const substitutions = new Map();
  for (let i = 0; i < sources.length; i++) {
    const srcCp = sources[i].codePointAt(0);
    const dstCp = targets[i].codePointAt(0);
    if (srcCp === undefined || dstCp === undefined) {continue;}
    if (srcCp < 128 || !isBmpNonSurrogate(srcCp) || !isBmpNonSurrogate(dstCp)) {continue;}
    if (!substitutions.has(srcCp)) {substitutions.set(srcCp, dstCp);}
  }
  for (let idx = 128; idx < CODEPAGE_ENTRIES; idx++) {
    const current = table[idx];
    if (current !== 0 && substitutions.has(current)) {
      table[idx] = substitutions.get(current);
    }
  }
  const out = Buffer.allocUnsafe(UIF_CODEPAGE_BYTES);
  for (let idx = 0; idx < CODEPAGE_ENTRIES; idx++) {
    out.writeUInt16LE(table[idx], idx * 2);
  }
  return out;
}
