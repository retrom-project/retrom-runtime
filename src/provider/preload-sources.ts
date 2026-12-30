import type {ContentSourceV1, ManagedInputPolicyV1} from "../../contracts/content-io/v1/content-io.js";
import {canonicalPath, integer, record, validateSource, type SourceContext} from "../content-io/source.js";
import {fail} from "../content-io/errors.js";
import type {TargetDeclaration} from "./declarations.js";
import type {AssetIndexV1, LaunchEnvelopeV1, RuntimeResourceV1} from "./module-api.js";
import {fileContentSource} from "./content-inputs.js";
import {fetchMetadataJson, indexByteBudget} from "./metadata.js";

const browserSandboxExcludedExtension = /\.(?:exe|dll|so|dylib|pdb|node|msi|bat|cmd|com|scr|vbs|appimage)$/iu;
const browserSandboxExcludedExact = new Set([
  "icudtl.dat",
  "v8_context_snapshot.bin",
  "snapshot_blob.bin",
  "natives_blob.bin",
  "resources.pak",
  "nw.pak",
  "nw_100_percent.pak",
  "nw_200_percent.pak",
  "chrome_100_percent.pak",
  "chrome_200_percent.pak",
  "vk_swiftshader_icd.json",
  "debug.log",
]);

/** Exclude native desktop wrapper binaries (NW.js / Electron / Win32) that browser sandbox runtimes never execute. */
export function isBrowserSandboxDesktopBinary(logicalPath: string): boolean {
  const lower = logicalPath.toLowerCase();
  if (/(?:^|\/)locales\/[^/]+\.pak(?:\.info)?$/u.test(lower)) {return true;}
  if (/(?:^|\/)(?:swiftshader|pnacl)\//u.test(lower)) {return true;}
  if (/(?:^|\/)[^/]+\.app\//u.test(lower)) {return true;}
  const slash = lower.lastIndexOf("/");
  const base = slash >= 0 ? lower.slice(slash + 1) : lower;
  return browserSandboxExcludedExtension.test(base) || browserSandboxExcludedExact.has(base);
}

/** Resolve exactly the immutable identities used by the managed adapters, before mounting a core. */
export async function preloadSources(target: TargetDeclaration, envelope: LaunchEnvelopeV1,
  assets: AssetIndexV1, context: SourceContext, signal: AbortSignal): Promise<ContentSourceV1[]> {
  const sources: ContentSourceV1[] = [];
  const filterDesktopBinaries = target.frameMode === "ISOLATED_ORIGIN_RESOURCE";
  for (const resource of envelope.resources) {
    const policy = target.contentIO[resource.role];
    if (!policy || !("bridge" in policy)) {continue;}
    const resolved = await resourceSources(resource, policy, signal);
    sources.push(...(filterDesktopBinaries
      ? resolved.filter(source => source.identity.kind !== "INDEX_ENTRY" || !isBrowserSandboxDesktopBinary(source.identity.logicalPath))
      : resolved));
  }
  for (const path of target.preloadAssetPaths ?? []) {
    const identity = assets[path];
    if (!identity || !target.assetPaths.includes(path)) {fail("SOURCE_INVALID");}
    sources.push({identity: {kind: "FILE_SHA256", sha256: identity.sha256}, sizeBytes: identity.sizeBytes,
      url: new URL(path, new URL(envelope.runtime.runtimeBaseUrl, location.href)).href,
      purpose: "CORE_ASSET", transport: "RANGE_REQUIRED", etagPolicy: "IMMUTABLE_ASSET", contentLengthPolicy: "EXACT_IF_PRESENT"});
  }
  return sources.map(source => validateSource(source, context));
}

export async function resourceSources(resource: RuntimeResourceV1, policy: ManagedInputPolicyV1, signal: AbortSignal): Promise<ContentSourceV1[]> {
  if (resource.kind === "FILE_TREE" || resource.kind === "NATIVE_WEB" || resource.kind === "ISOLATED_WEB") {
    const base = new URL(resource.indexUrl, location.href);
    const index = await fetchMetadataJson(base, indexByteBudget(100_000, 4096), signal);
    if (!record(index) || index.schemaVersion !== 1 || !Array.isArray(index.files) || index.files.length > 100_000) {fail("SOURCE_INVALID");}
    const seen = new Set<string>();
    return index.files.map(value => {
      if (!record(value) || typeof value.path !== "string" || !canonicalPath(value.path) || seen.has(value.path) ||
        !integer(value.sizeBytes, 0, policy.maxFileBytes) || typeof value.url !== "string") {fail("SOURCE_INVALID");}
      seen.add(value.path);
      const contentDigest = resource.kind === "FILE_TREE" ? resource.indexDigest ?? resource.contentDigest : resource.contentDigest;
      return projectContentSource(base, contentDigest, {path: value.path, sizeBytes: value.sizeBytes, url: value.url}, policy);
    });
  }
  const files = resource.kind === "BIOS_BUNDLE" || resource.kind === "EXTERNAL_FILE_SET" ? resource.files :
      "sha256" in resource ? [resource] : [];
  const purpose = ["game", "parent", "game-files", "media"].includes(resource.role) ? "GAME" : "FIRMWARE";
  return files.map(file => {
    if (file.sizeBytes > policy.maxFileBytes) {fail("BOUNDS");}
    return fileContentSource(file, policy, purpose);
  });
}

export function projectContentSource(base: URL, contentDigest: string, file: {path: string; sizeBytes: number; url: string},
    policy: ManagedInputPolicyV1): ContentSourceV1 {
  const url = new URL(file.url, base);
  if (url.origin !== base.origin || file.sizeBytes > policy.maxFileBytes) {fail("SOURCE_INVALID");}
  return {identity: {kind: "INDEX_ENTRY", projectDigest: contentDigest, logicalPath: file.path},
    url: url.href, sizeBytes: file.sizeBytes, purpose: "GAME", etagPolicy: "PIN_STRONG",
    transport: policy.mode === "RANGE" ? "RANGE_REQUIRED" : "WHOLE_ALLOWED", contentLengthPolicy: policy.contentLengthPolicy};
}
