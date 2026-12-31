import type {RuntimeContentFile} from "./types.js";
import {configurationFailure, isRuntimeOverlayPath, utf8Compare} from "./validation.js";

export const qliePackFooterBytes = 28;
export const qliePackMaxEvidenceFiles = 64;

const qliePackMagicStrings = [
  "FilePackVer1.0\0\0",
  "FilePackVer2.0\0\0",
  "FilePackVer3.0\0\0",
  "FilePackVer3.1\0\0",
] as const;

const qliePackMagics = qliePackMagicStrings.map(text => Uint8Array.from(text, ch => ch.charCodeAt(0)));
const gameDataPackPattern = /^(.*\/)?gamedata\/[^/]+\.pack$/iu;
const rootPackPattern = /^(.*\/)?[^/]+\.pack$/iu;
const uninstallPackPattern = /(?:^|\/)uninstalldata\.pack$/iu;
const relativeCandidatePattern = /^(?:gamedata\/)?[^/]+\.pack$/iu;

export type QliePackEvidence = Readonly<Record<string, {suffixBase64?: string; bytesBase64?: string}>>;

export function isQliePackFooter(bytes: Uint8Array): boolean {
  if (bytes.byteLength < qliePackFooterBytes) {return false;}
  const start = bytes.byteLength - qliePackFooterBytes;
  return qliePackMagics.some(magic => magic.every((byte, index) => bytes[start + index] === byte));
}

export function isQlieCandidatePackPath(logicalKey: string): boolean {
  return !isRuntimeOverlayPath(logicalKey) &&
    /\.pack$/iu.test(logicalKey) &&
    !uninstallPackPattern.test(logicalKey);
}

function packProjectRoot(logicalKey: string): string | null {
  if (!isQlieCandidatePackPath(logicalKey)) {return null;}
  const gameData = gameDataPackPattern.exec(logicalKey);
  if (gameData) {return gameData[1] ?? "";}
  const direct = rootPackPattern.exec(logicalKey);
  return direct ? (direct[1] ?? "") : null;
}

export function qlieProjectRoot(files: readonly RuntimeContentFile[]): string {
  const roots = new Set<string>();
  for (const file of files) {
    if (file.sizeBytes < qliePackFooterBytes) {continue;}
    const root = packProjectRoot(file.logicalKey);
    if (root !== null) {roots.add(root);}
  }
  const list = [...roots];
  if (list.includes("")) {return "";}
  if (list.length === 1) {return list[0];}
  if (list.length > 1) {
    const minDepth = Math.min(...list.map(dir => dir.split("/").length));
    const shallowest = list.filter(dir => dir.split("/").length === minDepth);
    if (shallowest.length === 1) {return shallowest[0];}
  }
  configurationFailure("RUNTIME_QLIE_PROJECT_INVALID");
}

export function qlieCandidatePacks(
  files: readonly RuntimeContentFile[],
  root = qlieProjectRoot(files),
): RuntimeContentFile[] {
  return files
    .filter(file => file.sizeBytes >= qliePackFooterBytes &&
      file.logicalKey.startsWith(root) &&
      isQlieCandidatePackPath(file.logicalKey) &&
      relativeCandidatePattern.test(file.logicalKey.slice(root.length)))
    .sort((left, right) => utf8Compare(left.logicalKey, right.logicalKey));
}

export function qlieEvidenceTargets(files: readonly RuntimeContentFile[]): RuntimeContentFile[] {
  try {
    return qlieCandidatePacks(files).slice(0, qliePackMaxEvidenceFiles);
  } catch {
    return [];
  }
}

export function validateQlieFiles(files: readonly RuntimeContentFile[], evidence?: QliePackEvidence): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  if (files.length === 0 || new Set(keys).size !== keys.length) {
    configurationFailure("RUNTIME_QLIE_PROJECT_INVALID");
  }
  const root = qlieProjectRoot(files);
  const packs = qlieCandidatePacks(files, root);
  if (packs.length === 0) {
    configurationFailure("RUNTIME_QLIE_PROJECT_INVALID");
  }
  if (!evidence) {return;}
  let inspected = 0;
  for (const pack of packs) {
    const sample = evidence[pack.logicalKey];
    const encoded = sample?.suffixBase64 ?? sample?.bytesBase64;
    if (encoded === undefined) {continue;}
    inspected += 1;
    const bytes = decodeBase64(encoded);
    if (bytes && isQliePackFooter(bytes)) {return;}
  }
  if (inspected > 0) {
    configurationFailure("RUNTIME_QLIE_PROJECT_INVALID");
  }
}

function decodeBase64(value: string): Uint8Array | null {
  try {return Uint8Array.from(atob(value), ch => ch.charCodeAt(0));}
  catch {return null;}
}
