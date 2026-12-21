import {catSystem2ProjectRoot, shiinaProjectRoot} from "../../dist/runtime/index.js";
import {safePath} from "../runtime-archive-input.mjs";

const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const fact = file => ({logicalKey: file.logicalKey, sizeBytes: file.sizeBytes, sha256: file.sha256});
const MAX_MANIFEST_BYTES = 256 * 1024;

function resolveBgiRoot(files, fallbackPrefix) {
  const candidates = files
    .filter(file => !file.logicalKey.split("/").includes(".retrom") && /(?:^|\/)system\.arc$/iu.test(file.logicalKey))
    .map(file => file.logicalKey.slice(0, file.logicalKey.lastIndexOf("/") + 1));
  if (!candidates.length) {return fallbackPrefix;}
  const unique = [...new Set(candidates)];
  const minDepth = Math.min(...unique.map(dir => dir.split("/").length));
  const shallowest = unique.filter(dir => dir.split("/").length === minDepth);
  return shallowest.length === 1 ? shallowest[0] : fallbackPrefix;
}

const OVERLAY_PLATFORM_SPECS = Object.freeze({
  kirikiri: {
    kind: "KIRIKIRI_RESOURCE_PATCH",
    hasEncoding: false,
    alwaysIsolate: false,
    fontExtensions: [],
    supportsUifCodepage: false,
    resolveRoot: (_files, fallbackPrefix) => fallbackPrefix,
  },
  bgi: {
    kind: "BGI_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    supportsUifCodepage: false,
    resolveRoot: resolveBgiRoot,
  },
  shiina: {
    kind: "SHIINA_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    supportsUifCodepage: false,
    resolveRoot: (files, fallbackPrefix) => {
      try {return shiinaProjectRoot(files);} catch {return fallbackPrefix;}
    },
  },
  catsystem2: {
    kind: "CATSYSTEM2_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    supportsUifCodepage: true,
    resolveRoot: (files, fallbackPrefix) => {
      try {return catSystem2ProjectRoot(files);} catch {return fallbackPrefix;}
    },
  },
  yuris: {
    kind: "YURIS_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    supportsUifCodepage: false,
    resolveRoot: () => "",
  },
  reallive: {
    kind: "REALLIVE_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    supportsUifCodepage: false,
    resolveRoot: () => "",
  },
});

export function overlayPlatformSpec(platformId) {
  return OVERLAY_PLATFORM_SPECS[platformId] ?? null;
}

export function detectOverlayFontPath(files, projectRoot, fontExtensions) {
  if (!fontExtensions?.length) {return undefined;}
  const matches = files
    .filter(file => {
      const rel = file.logicalKey.slice(projectRoot.length);
      return rel.length <= 240 && fontExtensions.some(ext => file.logicalKey.toLowerCase().endsWith(ext));
    })
    .sort((a, b) => compare(a.logicalKey, b.logicalKey));
  return matches.length ? matches[0].logicalKey : undefined;
}

export function buildOverlayManifestBytes({spec, projectRoot, overlayRoot, writtenFiles, sourceFiles, textEncoding, textCodepagePath, fontPath, label}) {
  const validSources = sourceFiles
    .filter(file => file.logicalKey.startsWith(projectRoot) && file.logicalKey.slice(projectRoot.length).split("/")[0] !== ".retrom")
    .map(fact)
    .sort((a, b) => compare(a.logicalKey, b.logicalKey));
  const resources = writtenFiles.map(fact).sort((a, b) => compare(a.logicalKey, b.logicalKey));
  const resolvedFontPath = fontPath ?? detectOverlayFontPath(writtenFiles, projectRoot, spec.fontExtensions);
  const manifest = {
    kind: spec.kind,
    version: 1,
    ...(label ? {label} : {}),
    overlayRoot,
    ...(spec.hasEncoding && textEncoding ? {textEncoding} : {}),
    ...(spec.hasEncoding && resolvedFontPath ? {fontPath: resolvedFontPath} : {}),
    ...(spec.supportsUifCodepage && textCodepagePath ? {textCodepagePath} : {}),
    ...(validSources.length ? {sourceFiles: validSources} : {}),
    resources,
  };
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  if (bytes.length > MAX_MANIFEST_BYTES) {throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");}
  return bytes;
}

export function makeOverlayPaths(projectRoot, id) {
  const relativeRoot = `.retrom/patches/${id}`;
  const overlayRoot = `${projectRoot}${relativeRoot}`;
  const manifest = `${projectRoot}.retrom/launches/${id}.json`;
  if (relativeRoot.length > 240 || !safePath(overlayRoot) || !safePath(manifest)) {
    throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");
  }
  return {overlayRoot, manifest};
}
