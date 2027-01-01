import type {RuntimeContentFile} from "./types.js";
import {configurationFailure, isRuntimeOverlayPath, utf8Compare} from "./validation.js";

export const n2systemHeaderBytes = 16;
export const n2systemMaxEvidenceFiles = 64;

const npaMagic = [0x4e, 0x50, 0x41, 0x01, 0x00, 0x00, 0x00] as const;
const npk2Magic = [0x4e, 0x50, 0x4b, 0x32] as const;
const pakMagic = [0x02, 0x00, 0x00, 0x00] as const;
const archivePathPattern = /^(.*\/)?[^/]+\.(?:npa|npk|pak)$/iu;
const directArchivePattern = /^[^/]+\.(?:npa|npk|pak)$/iu;
const unpackedScriptPattern = /^(.*\/)?nss\/[^/]+\.(?:nss|nsb)$/iu;
const directUnpackedScriptPattern = /^nss\/[^/]+\.(?:nss|nsb)$/iu;
const unpackedSupportPattern = /^(?:system\/system\.ini|system\.ini|(?:cg|sound|voice)\/.+)$/iu;
const priorityBankPattern = /^(?:nss|system)(?:[-_][^/.]+)?\.(?:npa|npk|pak)$/iu;
const maxNitroIndexBytes = 64 * 1024 * 1024;
const maxNitroPakEntries = 1_000_000;

export type N2SystemArchiveEvidence = Readonly<Record<string, {prefixBase64?: string; bytesBase64?: string}>>;

function matchesPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) {return false;}
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix[i]) {return false;}
  }
  return true;
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0;
}

function isNitroPakHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 16 || !matchesPrefix(bytes, pakMagic)) {return false;}
  const count = readU32LE(bytes, 4);
  const orig = readU32LE(bytes, 8);
  const comp = readU32LE(bytes, 12);
  return count > 0 && count <= maxNitroPakEntries &&
    orig > 0 && orig <= maxNitroIndexBytes &&
    comp > 0 && comp <= maxNitroIndexBytes;
}

function isNpaSgHeader(bytes: Uint8Array, options?: {logicalKey?: string; sizeBytes?: number}): boolean {
  if (bytes.byteLength < 8 || options?.sizeBytes === undefined || options.sizeBytes < 32) {return false;}
  if (options.logicalKey && !/\.npa$/iu.test(options.logicalKey)) {return false;}
  const tableSize = readU32LE(bytes, 0);
  return tableSize >= 24 && tableSize <= maxNitroIndexBytes && 4 + tableSize <= options.sizeBytes;
}

export function isN2SystemArchiveHeader(
  bytes: Uint8Array,
  options?: {logicalKey?: string; sizeBytes?: number},
): boolean {
  return matchesPrefix(bytes, npaMagic) ||
    matchesPrefix(bytes, npk2Magic) ||
    isNitroPakHeader(bytes) ||
    isNpaSgHeader(bytes, options);
}

export function isN2SystemCandidateArchivePath(logicalKey: string): boolean {
  return !isRuntimeOverlayPath(logicalKey) && archivePathPattern.test(logicalKey);
}

function hasUnpackedSupport(files: readonly RuntimeContentFile[], root: string): boolean {
  return files.some(file =>
    !isRuntimeOverlayPath(file.logicalKey) &&
    file.sizeBytes > 0 &&
    file.logicalKey.startsWith(root) &&
    unpackedSupportPattern.test(file.logicalKey.slice(root.length)),
  );
}

function hasUnpackedScripts(files: readonly RuntimeContentFile[], root: string): boolean {
  return files.some(file =>
    !isRuntimeOverlayPath(file.logicalKey) &&
    file.sizeBytes > 0 &&
    file.logicalKey.startsWith(root) &&
    directUnpackedScriptPattern.test(file.logicalKey.slice(root.length)),
  ) && hasUnpackedSupport(files, root);
}

export function n2systemProjectRoot(files: readonly RuntimeContentFile[]): string {
  const roots = new Set<string>();
  for (const file of files) {
    if (isRuntimeOverlayPath(file.logicalKey)) {continue;}
    if (file.sizeBytes >= n2systemHeaderBytes) {
      const archive = archivePathPattern.exec(file.logicalKey);
      if (archive) {roots.add(archive[1] ?? ""); continue;}
    }
    if (file.sizeBytes > 0) {
      const script = unpackedScriptPattern.exec(file.logicalKey);
      if (script) {
        const candidate = script[1] ?? "";
        if (hasUnpackedSupport(files, candidate)) {roots.add(candidate);}
      }
    }
  }
  const list = [...roots];
  if (list.includes("")) {return "";}
  if (list.length === 1) {return list[0]!;}
  if (list.length > 1) {
    const minDepth = Math.min(...list.map(dir => dir.split("/").length));
    const shallowest = list.filter(dir => dir.split("/").length === minDepth);
    if (shallowest.length === 1) {return shallowest[0]!;}
  }
  configurationFailure("RUNTIME_N2SYSTEM_PROJECT_INVALID");
}

function archiveSortOrder(root: string, left: RuntimeContentFile, right: RuntimeContentFile): number {
  const leftPriority = priorityBankPattern.test(left.logicalKey.slice(root.length)) ? 0 : 1;
  const rightPriority = priorityBankPattern.test(right.logicalKey.slice(root.length)) ? 0 : 1;
  return leftPriority !== rightPriority ? leftPriority - rightPriority : utf8Compare(left.logicalKey, right.logicalKey);
}

export function n2systemCandidateArchives(
  files: readonly RuntimeContentFile[],
  root = n2systemProjectRoot(files),
): RuntimeContentFile[] {
  return files
    .filter(file => file.sizeBytes >= n2systemHeaderBytes &&
      file.logicalKey.startsWith(root) &&
      !isRuntimeOverlayPath(file.logicalKey) &&
      directArchivePattern.test(file.logicalKey.slice(root.length)))
    .sort((left, right) => archiveSortOrder(root, left, right));
}

export function n2systemEvidenceTargets(files: readonly RuntimeContentFile[]): RuntimeContentFile[] {
  try {
    return n2systemCandidateArchives(files).slice(0, n2systemMaxEvidenceFiles);
  } catch {
    return [];
  }
}

export function validateN2SystemFiles(
  files: readonly RuntimeContentFile[],
  evidence?: N2SystemArchiveEvidence,
): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  if (files.length === 0 || new Set(keys).size !== keys.length) {
    configurationFailure("RUNTIME_N2SYSTEM_PROJECT_INVALID");
  }
  const root = n2systemProjectRoot(files);
  const archives = n2systemCandidateArchives(files, root);
  const unpacked = hasUnpackedScripts(files, root);
  if (archives.length === 0 && !unpacked) {
    configurationFailure("RUNTIME_N2SYSTEM_PROJECT_INVALID");
  }
  if (unpacked || !evidence) {return;}
  let inspected = 0;
  for (const archive of archives) {
    const sample = evidence[archive.logicalKey];
    const encoded = sample?.prefixBase64 ?? sample?.bytesBase64;
    if (encoded === undefined) {continue;}
    inspected += 1;
    const bytes = decodeBase64(encoded);
    if (bytes && isN2SystemArchiveHeader(bytes, {logicalKey: archive.logicalKey, sizeBytes: archive.sizeBytes})) {
      return;
    }
  }
  if (inspected > 0) {
    configurationFailure("RUNTIME_N2SYSTEM_PROJECT_INVALID");
  }
}

function decodeBase64(value: string): Uint8Array | null {
  try {return Uint8Array.from(atob(value), ch => ch.charCodeAt(0));}
  catch {return null;}
}
