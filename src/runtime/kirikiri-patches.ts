import type {ConfigureRequest} from "./configure.js";
import {hashBytes} from "./identity.js";
import {kirikiriProjectRoot} from "./kirikiri-entry.js";
import {bgiTextEncodings, type BgiTextEncoding} from "../bgi/encodings.js";
import type {RuntimeConfiguration, RuntimeContentFile} from "./types.js";
import {configurationFailure, digest, exact, logicalPath, object, utf8Compare} from "./validation.js";

type Input = Pick<ConfigureRequest, "files" | "evidence">;
type Fact = Pick<RuntimeContentFile, "logicalKey" | "sha256" | "sizeBytes">;
type Patch = {
  overlayRoot: string;
  optionRoot: string;
  label: string;
  textEncoding?: BgiTextEncoding;
  optionFontPath?: string;
};
type ManifestFile = {file: RuntimeContentFile; projectRoot: string; module: string};
type FileIndex = ReadonlyMap<string, RuntimeContentFile>;
export type ProjectLaunchResult = {
  items: {id: string; label: string; configuration: RuntimeConfiguration}[];
  selectedId: string;
};

const manifestBytes = 256 * 1024;
const maximumResources = 10_000;
const maximumPatches = 62;
const manifestPattern = /^(.*\/)?\.retrom\/launches\/([^/]+)\.json$/u;

/** Shared with evidence readers so only recognized metadata files need bounded text reads. */
export function isKirikiriPatchManifest(path: string): boolean {return manifestPattern.test(path);}

/** Every alternative preserves entry selection and independent copies of all unrelated core options. */
export function kirikiriPatchLaunches(input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult {
  const {configuration} = input;
  if (configuration.content.kind !== "KIRIKIRI_PROJECT") {return {items: [], selectedId: ""};}
  const patches = discover(input, "KIRIKIRI", configuration.content.entryFile);
  if (!patches.length) {return {items: [], selectedId: ""};}
  const items = [{id: "original", label: "原版资源", configuration: withKirikiriOverlay(configuration)}];
  items.push(...patches.map(patch => ({id: patch.overlayRoot, label: patch.label,
    configuration: withKirikiriOverlay(configuration, patch.optionRoot)})));
  const current = configuration.cores?.kirikiri2?.options?.overlayRoot;
  return {items, selectedId: resolveSelectedId(items, patches, current, configuration)};
}

/** Project Original + Patched launch schemes for BGI projects with verified `.retrom/launches/` manifests. */
export function bgiPatchLaunches(input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult {
  const {configuration} = input;
  if (configuration.content.kind !== "BGI_PROJECT") {return {items: [], selectedId: ""};}
  const patches = discover(input, "BGI", configuration.content.entryFile);
  if (!patches.length) {return {items: [], selectedId: ""};}
  const items = [{id: "original", label: "原版资源", configuration: withBgiOverlay(configuration)}];
  items.push(...patches.map(patch => ({id: patch.overlayRoot, label: patch.label,
    configuration: withBgiOverlay(configuration, patch)})));
  const current = configuration.cores?.ethornell?.options?.overlayRoot;
  return {items, selectedId: resolveSelectedId(items, patches, current, configuration)};
}

/** Unified read-only launch-scheme projection across supported patch-overlay project kinds. */
export function projectLaunchOptions(input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult {
  if (input.configuration.content.kind === "KIRIKIRI_PROJECT") {return kirikiriPatchLaunches(input);}
  if (input.configuration.content.kind === "BGI_PROJECT") {return bgiPatchLaunches(input);}
  return {items: [], selectedId: ""};
}

/** Import may select one proven patch; ambiguity requires an explicit launch choice. */
export function defaultKirikiriPatchOptions(input: Input & {entryFile?: string}): {overlayRoot: string} | undefined {
  const patches = discover(input, "KIRIKIRI", input.entryFile);
  if (patches.length > 1) {
    configurationFailure("RUNTIME_LAUNCH_REQUIRED", {candidates: JSON.stringify(patches.map(patch => patch.overlayRoot))});
  }
  return patches.length ? {overlayRoot: patches[0].optionRoot} : undefined;
}

/** BGI import selects a unique proven patch as default; 0 patches keeps `textEncoding: "auto"`. */
export function defaultBgiPatchOptions(input: Input & {entryFile?: string}): {textEncoding: BgiTextEncoding; overlayRoot?: string; overlayFontPath?: string} {
  const patches = discover(input, "BGI", input.entryFile);
  if (patches.length > 1) {
    configurationFailure("RUNTIME_LAUNCH_REQUIRED", {candidates: JSON.stringify(patches.map(patch => patch.overlayRoot))});
  }
  if (!patches.length) {return {textEncoding: "auto"};}
  const patch = patches[0];
  return {
    textEncoding: patch.textEncoding ?? "auto",
    overlayRoot: patch.optionRoot,
    ...(patch.optionFontPath ? {overlayFontPath: patch.optionFontPath} : {}),
  };
}

function resolveSelectedId(
  items: {id: string; label: string; configuration: RuntimeConfiguration}[],
  patches: readonly Patch[],
  current: unknown,
  configuration: RuntimeConfiguration,
): string {
  if (typeof current !== "string") {return "original";}
  const active = patches.find(patch => patch.optionRoot === current);
  if (active) {return active.overlayRoot;}
  const selectedId = `custom:${current}`;
  items.push({id: selectedId, label: "自定义覆盖目录", configuration: structuredClone(configuration)});
  return selectedId;
}

function discover(input: Input, kind: "KIRIKIRI" | "BGI", entryFile?: string): Patch[] {
  const projectRoot = entryFile === undefined ? undefined
    : kind === "KIRIKIRI" ? kirikiriProjectRoot(entryFile) : entryFile.slice(0, entryFile.lastIndexOf("/") + 1);
  const manifests = input.files.flatMap(file => {
    const match = manifestPattern.exec(file.logicalKey);
    if (!match || projectRoot !== undefined && (match[1] ?? "") !== projectRoot) {return [];}
    return [{file, projectRoot: match[1] ?? "", module: match[2]}];
  });
  if (!manifests.length) {return [];}
  if (manifests.length > maximumPatches) {invalid(manifests[0].file.logicalKey, "too many resource patch manifests");}
  manifests.sort((left, right) => utf8Compare(left.file.logicalKey, right.file.logicalKey));
  const files = new Map(input.files.map(file => [file.logicalKey, file]));
  if (files.size !== input.files.length) {invalid(manifests[0].file.logicalKey, "duplicate content paths");}
  const patches = manifests.map(manifest => kind === "KIRIKIRI"
    ? parseKirikiriManifest(input, files, manifest) : parseBgiManifest(input, files, manifest));
  if (new Set(patches.map(patch => patch.overlayRoot)).size !== patches.length) {
    invalid(manifests[0].file.logicalKey, "duplicate overlay roots");
  }
  return patches;
}

function parseJsonManifest(input: Input, file: RuntimeContentFile): Record<string, unknown> {
  const path = file.logicalKey;
  let value: unknown;
  try {value = JSON.parse(manifestText(input, file));} catch {invalid(path, "invalid JSON");}
  if (!object(value)) {invalid(path, "invalid manifest schema");}
  return value;
}

function parseCommonOverlay(value: Record<string, unknown>, files: FileIndex, {file, projectRoot}: ManifestFile) {
  const path = file.logicalKey;
  const overlayRoot = value.overlayRoot;
  if (!logicalPath(overlayRoot) || !overlayRoot.startsWith(`${projectRoot}.retrom/patches/`)) {
    invalid(path, "overlay root must be a safe directory in the same project");
  }
  const optionRoot = overlayRoot.slice(projectRoot.length);
  if (optionRoot.length > 240) {invalid(path, "overlay root exceeds the core option length limit");}
  const resources = factList(value.resources, files, path);
  const resourcePaths = new Set(resources.map(resource => resource.logicalKey));
  if (!resources.every(resource => resource.logicalKey.startsWith(`${overlayRoot}/`))) {
    invalid(path, "resources must be inside their overlay root");
  }
  for (const key of files.keys()) {
    if (key.startsWith(`${overlayRoot}/`) && !resourcePaths.has(key)) {invalid(path, "unlisted overlay resource");}
  }
  return {overlayRoot, optionRoot, resourcePaths};
}

function validateSourceFiles(raw: unknown, files: FileIndex, projectRoot: string, path: string) {
  const sources = factList(raw, files, path);
  for (const source of sources) {
    const relative = source.logicalKey.slice(projectRoot.length);
    if (!source.logicalKey.startsWith(projectRoot) || relative.split("/")[0] === ".retrom") {
      invalid(path, "source files must belong to the project's original resources");
    }
  }
}

function parseKirikiriManifest(input: Input, files: FileIndex, manifest: ManifestFile): Patch {
  const value = parseJsonManifest(input, manifest.file);
  const path = manifest.file.logicalKey;
  if (!exact(value, ["kind", "version", "sourceFiles", "overlayRoot", "resources"]) ||
    value.kind !== "KIRIKIRI_RESOURCE_PATCH" || value.version !== 1) {invalid(path, "invalid manifest schema");}
  const {overlayRoot, optionRoot} = parseCommonOverlay(value, files, manifest);
  validateSourceFiles(value.sourceFiles, files, manifest.projectRoot, path);
  return {overlayRoot, optionRoot, label: `资源补丁：${manifest.module}`};
}

function parseBgiManifest(input: Input, files: FileIndex, manifest: ManifestFile): Patch {
  const value = parseJsonManifest(input, manifest.file);
  const path = manifest.file.logicalKey;
  if (!exact(value, ["kind", "version", "overlayRoot", "resources"], ["label", "textEncoding", "fontPath", "sourceFiles"]) ||
    value.kind !== "BGI_RESOURCE_PATCH" || value.version !== 1) {invalid(path, "invalid manifest schema");}
  const {overlayRoot, optionRoot, resourcePaths} = parseCommonOverlay(value, files, manifest);
  if (value.sourceFiles !== undefined) {validateSourceFiles(value.sourceFiles, files, manifest.projectRoot, path);}
  const label = parseOptionalLabel(value.label, manifest.module, path);
  const textEncoding = parseOptionalEncoding(value.textEncoding, path);
  const optionFontPath = parseOptionalFontPath(value.fontPath, overlayRoot, manifest.projectRoot, resourcePaths, path);
  return {overlayRoot, optionRoot, label, textEncoding, ...(optionFontPath ? {optionFontPath} : {})};
}

function parseOptionalLabel(raw: unknown, module: string, path: string): string {
  if (raw === undefined) {return `资源补丁：${module}`;}
  if (typeof raw !== "string") {invalid(path, "label must be a string");}
  const trimmed = raw.trim();
  if (!trimmed.length || trimmed.length > 80 || [...trimmed].some(ch => {const cp = ch.codePointAt(0)!; return cp < 32 || cp === 127;})) {
    invalid(path, "invalid label");
  }
  return trimmed;
}

function parseOptionalEncoding(raw: unknown, path: string): BgiTextEncoding {
  if (raw === undefined) {return "auto";}
  if (typeof raw !== "string" || !(bgiTextEncodings as readonly string[]).includes(raw)) {invalid(path, "invalid textEncoding");}
  return raw as BgiTextEncoding;
}

function parseOptionalFontPath(raw: unknown, overlayRoot: string, projectRoot: string, resourcePaths: ReadonlySet<string>, path: string): string | undefined {
  if (raw === undefined) {return undefined;}
  if (!logicalPath(raw) || !raw.startsWith(`${overlayRoot}/`) || !resourcePaths.has(raw)) {
    invalid(path, "fontPath must reference a listed resource inside overlayRoot");
  }
  const relative = raw.slice(projectRoot.length);
  if (relative.length > 240) {invalid(path, "fontPath exceeds option length limit");}
  return relative;
}

function manifestText(input: Input, file: RuntimeContentFile): string {
  const text = input.evidence?.[file.logicalKey]?.text;
  if (!logicalPath(file.logicalKey) || !digest(file.sha256) || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 ||
    file.sizeBytes > manifestBytes || typeof text !== "string" || text.length > manifestBytes) {
    invalid(file.logicalKey, "manifest requires bounded text evidence");
  }
  const bytes = new TextEncoder().encode(text);
  if (bytes.length !== file.sizeBytes || hashBytes(bytes) !== file.sha256) {
    invalid(file.logicalKey, "manifest evidence does not match immutable file facts");
  }
  return text;
}

function factList(value: unknown, files: FileIndex, manifest: string): Fact[] {
  if (!Array.isArray(value) || !value.length || value.length > maximumResources) {
    invalid(manifest, "file lists must contain between 1 and 10000 entries");
  }
  const seen = new Set<string>();
  return value.map(entry => {
    if (!object(entry) || !exact(entry, ["logicalKey", "sizeBytes", "sha256"]) || !logicalPath(entry.logicalKey) ||
      !digest(entry.sha256) || !Number.isSafeInteger(entry.sizeBytes) || (entry.sizeBytes as number) < 0 || seen.has(entry.logicalKey)) {
      invalid(manifest, "invalid or duplicate file fact");
    }
    const actual = files.get(entry.logicalKey);
    if (!actual || actual.sizeBytes !== entry.sizeBytes || actual.sha256 !== entry.sha256) {
      invalid(manifest, "referenced file facts do not match content");
    }
    seen.add(entry.logicalKey);
    return {logicalKey: entry.logicalKey, sizeBytes: entry.sizeBytes as number, sha256: entry.sha256};
  });
}

function withKirikiriOverlay(configuration: RuntimeConfiguration, overlayRoot?: string): RuntimeConfiguration {
  const result = structuredClone(configuration);
  if (overlayRoot !== undefined) {
    result.cores ??= {};
    result.cores.kirikiri2 ??= {};
    result.cores.kirikiri2.options ??= {};
    result.cores.kirikiri2.options.overlayRoot = overlayRoot;
  } else if (result.cores?.kirikiri2) {
    const core = result.cores.kirikiri2;
    if (core.options) {
      delete core.options.overlayRoot;
      if (!Object.keys(core.options).length) {delete core.options;}
    }
    if (!Object.keys(core).length) {delete result.cores.kirikiri2;}
    if (!Object.keys(result.cores).length) {delete result.cores;}
  }
  return result;
}

function withBgiOverlay(configuration: RuntimeConfiguration, patch?: Patch): RuntimeConfiguration {
  const result = structuredClone(configuration);
  result.cores ??= {};
  result.cores.ethornell ??= {};
  const options = {...result.cores.ethornell.options};
  if (patch) {
    options.textEncoding = patch.textEncoding ?? "auto";
    options.overlayRoot = patch.optionRoot;
    if (patch.optionFontPath) {options.overlayFontPath = patch.optionFontPath;}
    else {delete options.overlayFontPath;}
  } else {
    options.textEncoding = "auto";
    delete options.overlayRoot;
    delete options.overlayFontPath;
  }
  result.cores.ethornell.options = options;
  return result;
}

function invalid(manifest: string, reason: string): never {
  configurationFailure("RUNTIME_PATCH_MANIFEST_INVALID", {manifest, reason});
}
