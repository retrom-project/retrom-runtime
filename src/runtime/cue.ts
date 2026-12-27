import {configurationFailure, logicalPath} from "./validation.js";

type Reference = {logicalKey: string; relativeTo: string; relativePath: string};

/** Decode once for both discovery and loading. Legacy names require unambiguous file evidence. */
export function cueContentReferences(bytes: Uint8Array, entry: string, available: readonly string[]): Reference[] {
  return sheetContentReferences(bytes, entry, available, parsedCue, "RUNTIME_CUE_INVALID", "RUNTIME_CUE_ENCODING_REQUIRED");
}

/** Decode Dreamcast GDI track sheets once for both discovery and loading. */
export function gdiContentReferences(bytes: Uint8Array, entry: string, available: readonly string[]): Reference[] {
  return sheetContentReferences(bytes, entry, available, parsedGdi, "RUNTIME_GDI_INVALID", "RUNTIME_GDI_ENCODING_REQUIRED");
}

function sheetContentReferences(
  bytes: Uint8Array,
  entry: string,
  available: readonly string[],
  parse: (text: string, entry: string) => Reference[] | undefined,
  invalidCode: string,
  encodingCode: string,
): Reference[] {
  if (bytes.length > 1024 * 1024 || !logicalPath(entry)) {configurationFailure(invalidCode);}
  const bom = bomEncoding(bytes);
  const unicode = decoded(bytes, bom ?? "utf-8");
  if (unicode !== undefined || bom) {
    const references = unicode === undefined ? undefined : parse(unicode, entry);
    if (!references) {configurationFailure(invalidCode);}
    return references;
  }
  const candidates: Reference[][] = [];
  for (const encoding of ["shift_jis", "gb18030"]) {
    const text = decoded(bytes, encoding), references = text === undefined ? undefined : parse(text, entry);
    if (references && !candidates.some(candidate => JSON.stringify(candidate) === JSON.stringify(references))) {candidates.push(references);}
  }
  if (!candidates.length) {configurationFailure(invalidCode);}
  if (candidates.length === 1) {return candidates[0];}
  const complete = candidates.filter(references => references.every(reference =>
    available.filter(key => key.toLowerCase() === reference.logicalKey.toLowerCase()).length === 1));
  if (complete.length === 1) {return complete[0];}
  configurationFailure(encodingCode, {entryFile: entry});
}

function bomEncoding(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {return "utf-16le";}
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {return "utf-16be";}
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {return "utf-8";}
  return undefined;
}

function decoded(bytes: Uint8Array, encoding: string): string | undefined {
  try {return new TextDecoder(encoding, {fatal: true}).decode(bytes);} catch {return undefined;}
}

function parsedCue(text: string, entry: string): Reference[] | undefined {
  const root = entry.slice(0, entry.lastIndexOf("/") + 1), references: Reference[] = [];
  for (const line of text.split(/\r?\n/u)) {
    if (!/^\s*FILE\s/iu.test(line)) {continue;}
    const match = /^\s*FILE\s+(?:"([^"]+)"|(\S+))\s+\S+\s*$/iu.exec(line), name = match?.[1] ?? match?.[2];
    if (!logicalPath(name) || !logicalPath(root + name)) {return undefined;}
    references.push({logicalKey: root + name, relativeTo: entry, relativePath: name});
  }
  return references.length ? references : undefined;
}

function parsedGdi(text: string, entry: string): Reference[] | undefined {
  const root = entry.slice(0, entry.lastIndexOf("/") + 1);
  const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  const countMatch = /^(\d+)$/u.exec(lines[0] ?? "");
  const trackCount = countMatch ? Number(countMatch[1]) : 0;
  if (trackCount < 3 || trackCount > 99 || lines.length !== trackCount + 1) {return undefined;}
  const references: Reference[] = [];
  for (let index = 1; index <= trackCount; index++) {
    const match = /^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(?:"([^"]+)"|(\S+))\s+(-?\d+)$/u.exec(lines[index]);
    if (!match) {return undefined;}
    const track = Number(match[1]), ctrl = Number(match[3]), sectorSize = Number(match[4]);
    const name = match[5] ?? match[6];
    if (track < 1 || track > trackCount || ctrl !== 0 && ctrl !== 4 || sectorSize !== 2048 && sectorSize !== 2352 ||
      !logicalPath(name) || !logicalPath(root + name)) {return undefined;}
    references.push({logicalKey: root + name, relativeTo: entry, relativePath: name});
  }
  return references;
}
