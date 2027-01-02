import type {RuntimeContentFile} from "./types.js";
import {configurationFailure, isRuntimeOverlayPath, utf8Compare} from "./validation.js";

export const majiroHeaderBytes = 16;
export const majiroMaxEvidenceFiles = 64;

// 16-byte Majiro archive magics: "MajiroArcV1.000\0" .. "MajiroArcV3.000\0"
const majiroArcMagics: readonly (readonly number[])[] = [
  [0x4d, 0x61, 0x6a, 0x69, 0x72, 0x6f, 0x41, 0x72, 0x63, 0x56, 0x31, 0x2e, 0x30, 0x30, 0x30, 0x00],
  [0x4d, 0x61, 0x6a, 0x69, 0x72, 0x6f, 0x41, 0x72, 0x63, 0x56, 0x32, 0x2e, 0x30, 0x30, 0x30, 0x00],
  [0x4d, 0x61, 0x6a, 0x69, 0x72, 0x6f, 0x41, 0x72, 0x63, 0x56, 0x33, 0x2e, 0x30, 0x30, 0x30, 0x00],
];

// 16-byte Majiro compiled script magics: "MajiroObjV1.000\0" / "MajiroObjX1.000\0"
const majiroScriptMagics: readonly (readonly number[])[] = [
  [0x4d, 0x61, 0x6a, 0x69, 0x72, 0x6f, 0x4f, 0x62, 0x6a, 0x56, 0x31, 0x2e, 0x30, 0x30, 0x30, 0x00],
  [0x4d, 0x61, 0x6a, 0x69, 0x72, 0x6f, 0x4f, 0x62, 0x6a, 0x58, 0x31, 0x2e, 0x30, 0x30, 0x30, 0x00],
];

const archivePathPattern = /^(.*\/)?[^/]+\.arc$/iu;
const directArchivePattern = /^[^/]+\.arc$/iu;
const startScriptPattern = /^(.*\/)?start\.mjo$/iu;
const directStartScriptPattern = /^start\.mjo$/iu;
const priorityArchivePattern = /^(?:scenario|data|fastdata|update|stream)\d*\.arc$/iu;

export type MajiroArchiveEvidence = Readonly<Record<string, {prefixBase64?: string; bytesBase64?: string}>>;

function matchesAnyPrefix(bytes: Uint8Array, prefixes: readonly (readonly number[])[]): boolean {
  return prefixes.some(prefix => {
    if (bytes.byteLength < prefix.length) {return false;}
    for (let i = 0; i < prefix.length; i += 1) {
      if (bytes[i] !== prefix[i]) {return false;}
    }
    return true;
  });
}

export function isMajiroArchiveHeader(bytes: Uint8Array): boolean {
  return matchesAnyPrefix(bytes, majiroArcMagics);
}

export function isMajiroScriptHeader(bytes: Uint8Array): boolean {
  return matchesAnyPrefix(bytes, majiroScriptMagics);
}

export function isMajiroCandidateArchivePath(logicalKey: string): boolean {
  return !isRuntimeOverlayPath(logicalKey) && archivePathPattern.test(logicalKey);
}

export function majiroProjectRoot(files: readonly RuntimeContentFile[]): string {
  const roots = new Set<string>();
  for (const file of files) {
    if (isRuntimeOverlayPath(file.logicalKey) || file.sizeBytes < majiroHeaderBytes) {continue;}
    const archive = archivePathPattern.exec(file.logicalKey);
    if (archive) {roots.add(archive[1] ?? ""); continue;}
    const script = startScriptPattern.exec(file.logicalKey);
    if (script) {roots.add(script[1] ?? "");}
  }
  const list = [...roots];
  if (list.includes("")) {return "";}
  if (list.length === 1) {return list[0]!;}
  if (list.length > 1) {
    const minDepth = Math.min(...list.map(dir => dir.split("/").length));
    const shallowest = list.filter(dir => dir.split("/").length === minDepth);
    if (shallowest.length === 1) {return shallowest[0]!;}
  }
  configurationFailure("RUNTIME_MAJIRO_PROJECT_INVALID");
}

function directRootEntries(
  files: readonly RuntimeContentFile[],
  root: string,
  pattern: RegExp,
): RuntimeContentFile[] {
  const matched: RuntimeContentFile[] = [];
  for (const file of files) {
    if (file.sizeBytes < majiroHeaderBytes || isRuntimeOverlayPath(file.logicalKey)) {continue;}
    if (!file.logicalKey.startsWith(root)) {continue;}
    if (pattern.test(file.logicalKey.slice(root.length))) {matched.push(file);}
  }
  return matched;
}

export function majiroCandidateArchives(
  files: readonly RuntimeContentFile[],
  root = majiroProjectRoot(files),
): RuntimeContentFile[] {
  return directRootEntries(files, root, directArchivePattern).sort((a, b) => {
    const rankA = priorityArchivePattern.test(a.logicalKey.slice(root.length)) ? 0 : 1;
    const rankB = priorityArchivePattern.test(b.logicalKey.slice(root.length)) ? 0 : 1;
    return rankA - rankB || utf8Compare(a.logicalKey, b.logicalKey);
  });
}

function majiroDirectStartScripts(
  files: readonly RuntimeContentFile[],
  root: string,
): RuntimeContentFile[] {
  return directRootEntries(files, root, directStartScriptPattern)
    .sort((a, b) => utf8Compare(a.logicalKey, b.logicalKey));
}

export function majiroEvidenceTargets(files: readonly RuntimeContentFile[]): RuntimeContentFile[] {
  try {
    const root = majiroProjectRoot(files);
    return [...majiroCandidateArchives(files, root), ...majiroDirectStartScripts(files, root)]
      .slice(0, majiroMaxEvidenceFiles);
  } catch {
    return [];
  }
}

function verifyHeaderEvidence(
  files: readonly RuntimeContentFile[],
  evidence: MajiroArchiveEvidence,
  matches: (bytes: Uint8Array) => boolean,
): {inspected: number; matched: boolean} {
  let inspected = 0;
  for (const file of files) {
    const sample = evidence[file.logicalKey];
    const encoded = sample?.prefixBase64 ?? sample?.bytesBase64;
    if (encoded === undefined) {continue;}
    inspected += 1;
    const bytes = decodeBase64(encoded);
    if (bytes && matches(bytes)) {return {inspected, matched: true};}
  }
  return {inspected, matched: false};
}

export function validateMajiroFiles(
  files: readonly RuntimeContentFile[],
  evidence?: MajiroArchiveEvidence,
): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  if (files.length === 0 || new Set(keys).size !== keys.length) {
    configurationFailure("RUNTIME_MAJIRO_PROJECT_INVALID");
  }
  const root = majiroProjectRoot(files);
  const archives = majiroCandidateArchives(files, root);
  const starts = majiroDirectStartScripts(files, root);
  if (archives.length === 0 && starts.length === 0) {
    configurationFailure("RUNTIME_MAJIRO_PROJECT_INVALID");
  }
  if (!evidence) {return;}
  const arcResult = verifyHeaderEvidence(archives, evidence, isMajiroArchiveHeader);
  if (arcResult.matched) {return;}
  const scriptResult = verifyHeaderEvidence(starts, evidence, isMajiroScriptHeader);
  if (scriptResult.matched) {return;}
  if (arcResult.inspected + scriptResult.inspected > 0) {
    configurationFailure("RUNTIME_MAJIRO_PROJECT_INVALID");
  }
}

function decodeBase64(value: string): Uint8Array | null {
  try {return Uint8Array.from(atob(value), ch => ch.charCodeAt(0));}
  catch {return null;}
}
