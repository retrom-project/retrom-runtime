import type {RuntimeContentFile} from "./types.js";
import {configurationFailure, isRuntimeOverlayPath, utf8Compare} from "./validation.js";

export const nexasHeaderBytes = 16;
export const nexasMaxEvidenceFiles = 64;

const maxPacEntries = 100_000;
const maxPacPackType = 7;
const maxPacV0HeaderBytes = 64 * 1024 * 1024;
const pacPathPattern = /^(.*\/)?[^/]+\.pac$/iu;
const directPacPattern = /^[^/]+\.pac$/iu;
const unpackedScriptPattern = /^(.*\/)?script\/[^/]+\.bin$/iu;
const directUnpackedScriptPattern = /^script\/[^/]+\.bin$/iu;
const unpackedConfigPattern = /^(?:config\/)?system\.dat$/iu;
const priorityPacPattern = /^(?:script|config|table|system|visual|update|dat)\d*\.pac$/iu;

export type NexasArchiveEvidence = Readonly<Record<string, {prefixBase64?: string; bytesBase64?: string}>>;

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0;
}

function isNexasPacV1Header(bytes: Uint8Array): boolean {
  // Reject SoftPAL PAC v2 ("PAC " with 0x20 at offset 3); NeXAS V1 carries count and pack type (0..7).
  if (bytes.byteLength < 12 || bytes[3] === 0x20) {return false;}
  const count = readUint32LE(bytes, 4);
  const packType = readUint32LE(bytes, 8);
  return count >= 1 && count <= maxPacEntries && packType <= maxPacPackType;
}

function isNexasPacV0Header(bytes: Uint8Array, sizeBytes?: number): boolean {
  if (bytes.byteLength < 16) {return false;}
  const headerSize = readUint32LE(bytes, 3);
  const upperBound = sizeBytes !== undefined ? sizeBytes : maxPacV0HeaderBytes;
  if (headerSize < 16 || headerSize > upperBound || headerSize > maxPacV0HeaderBytes) {return false;}
  const encodedFirst = bytes[7]!;
  if (encodedFirst === 0) {return false;}
  const decodedFirst = (~encodedFirst) & 0xff;
  return decodedFirst >= 0x20 && decodedFirst !== 0x7f;
}

/** Validate a bounded 16-byte prefix of a NeXAS V1 or V0 `.pac` archive header. */
export function isNexasArchiveHeader(bytes: Uint8Array, options?: {sizeBytes?: number}): boolean {
  if (bytes.byteLength < 12 || bytes[0] !== 0x50 || bytes[1] !== 0x41 || bytes[2] !== 0x43) {return false;}
  return isNexasPacV1Header(bytes) || isNexasPacV0Header(bytes, options?.sizeBytes);
}

export function isNexasCandidateArchivePath(logicalKey: string): boolean {
  return !isRuntimeOverlayPath(logicalKey) && pacPathPattern.test(logicalKey);
}

function hasUnpackedConfig(files: readonly RuntimeContentFile[], root: string): boolean {
  return files.some(file =>
    !isRuntimeOverlayPath(file.logicalKey) &&
    file.sizeBytes > 0 &&
    file.logicalKey.startsWith(root) &&
    unpackedConfigPattern.test(file.logicalKey.slice(root.length)),
  );
}

function hasUnpackedNexasScripts(files: readonly RuntimeContentFile[], root: string): boolean {
  return hasUnpackedConfig(files, root) && files.some(file =>
    !isRuntimeOverlayPath(file.logicalKey) &&
    file.sizeBytes > 0 &&
    file.logicalKey.startsWith(root) &&
    directUnpackedScriptPattern.test(file.logicalKey.slice(root.length)),
  );
}

function resolveUniqueRoot(dirs: ReadonlySet<string>): string {
  if (dirs.has("")) {return "";}
  let bestDepth = Infinity;
  let winner: string | null = null;
  let tied = false;
  for (const dir of dirs) {
    const depth = dir.split("/").length;
    if (depth < bestDepth) {
      bestDepth = depth;
      winner = dir;
      tied = false;
    } else if (depth === bestDepth) {
      tied = true;
    }
  }
  if (winner !== null && !tied) {return winner;}
  configurationFailure("RUNTIME_NEXAS_PROJECT_INVALID");
}

export function nexasProjectRoot(files: readonly RuntimeContentFile[]): string {
  const active = files.filter(file => !isRuntimeOverlayPath(file.logicalKey));
  const dirs = new Set<string>();
  for (const file of active) {
    const pacDir = file.sizeBytes >= nexasHeaderBytes ? pacPathPattern.exec(file.logicalKey)?.[1] : undefined;
    if (pacDir !== undefined || (file.sizeBytes >= nexasHeaderBytes && directPacPattern.test(file.logicalKey))) {
      dirs.add(pacDir ?? "");
      continue;
    }
    const scriptMatch = file.sizeBytes > 0 ? unpackedScriptPattern.exec(file.logicalKey) : null;
    if (scriptMatch && hasUnpackedConfig(active, scriptMatch[1] ?? "")) {
      dirs.add(scriptMatch[1] ?? "");
    }
  }
  return resolveUniqueRoot(dirs);
}

export function nexasCandidateArchives(
  files: readonly RuntimeContentFile[],
  root = nexasProjectRoot(files),
): RuntimeContentFile[] {
  const direct = files.filter(file =>
    file.sizeBytes >= nexasHeaderBytes &&
    !isRuntimeOverlayPath(file.logicalKey) &&
    file.logicalKey.startsWith(root) &&
    directPacPattern.test(file.logicalKey.slice(root.length)),
  );
  return direct.sort((left, right) => {
    const leftCore = priorityPacPattern.test(left.logicalKey.slice(root.length)) ? 0 : 1;
    const rightCore = priorityPacPattern.test(right.logicalKey.slice(root.length)) ? 0 : 1;
    return leftCore !== rightCore ? leftCore - rightCore : utf8Compare(left.logicalKey, right.logicalKey);
  });
}

export function nexasEvidenceTargets(files: readonly RuntimeContentFile[]): RuntimeContentFile[] {
  try {
    return nexasCandidateArchives(files).slice(0, nexasMaxEvidenceFiles);
  } catch {
    return [];
  }
}

export function validateNexasFiles(
  files: readonly RuntimeContentFile[],
  evidence?: NexasArchiveEvidence,
): void {
  const folded = new Set<string>();
  for (const file of files) {
    const lower = file.logicalKey.toLowerCase();
    if (folded.has(lower)) {configurationFailure("RUNTIME_NEXAS_PROJECT_INVALID");}
    folded.add(lower);
  }
  if (folded.size === 0) {configurationFailure("RUNTIME_NEXAS_PROJECT_INVALID");}
  const root = nexasProjectRoot(files);
  const archives = nexasCandidateArchives(files, root);
  const unpacked = hasUnpackedNexasScripts(files, root);
  if (archives.length === 0 && !unpacked) {configurationFailure("RUNTIME_NEXAS_PROJECT_INVALID");}
  if (unpacked || !evidence) {return;}
  let checked = 0;
  for (const archive of archives) {
    const sample = evidence[archive.logicalKey];
    const encoded = sample?.prefixBase64 ?? sample?.bytesBase64;
    if (encoded === undefined) {continue;}
    checked += 1;
    const decoded = decodeBase64Sample(encoded);
    if (decoded && isNexasArchiveHeader(decoded, {sizeBytes: archive.sizeBytes})) {return;}
  }
  if (checked > 0) {configurationFailure("RUNTIME_NEXAS_PROJECT_INVALID");}
}

function decodeBase64Sample(encoded: string): Uint8Array | null {
  try {return Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));}
  catch {return null;}
}
