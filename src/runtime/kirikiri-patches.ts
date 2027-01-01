import type {ConfigureRequest} from "./configure.js";
import {catSystem2ProjectRoot, livemakerProjectRoot, n2systemProjectRoot, qlieProjectRoot, shiinaProjectRoot, wolfProjectRoot} from "./configuration.js";
import {hashBytes} from "./identity.js";
import {kirikiriProjectRoot} from "./kirikiri-entry.js";
import {kirikiriOverlayArchives} from "../kirikiri/overlays.js";
import {bgiTextEncodings, type BgiTextEncoding} from "../bgi/encodings.js";
import {openshiinaTextEncodings, type OpenShiinaTextEncoding} from "../openshiina/encodings.js";
import {catSystem2TextEncodings, catSystem2TextCodepageBytes, type CatSystem2TextEncoding} from "../catsystem2/options.js";
import {livenyanTextEncodings, livenyanTextCodepageBytes, type LivenyanTextEncoding} from "../livenyan/encodings.js";
import {n2systemTextEncodings, type N2SystemTextEncoding} from "../n2system/encodings.js";
import {qlieTextEncodings, type QlieTextEncoding} from "../qlie/encodings.js";
import {wolfTextEncodings, type WolfTextEncoding} from "../wolf/encodings.js";
import {ai5TextEncodings, type Ai5TextEncoding} from "../ai5/adapter.js";
import {yurisTextEncodings, type YurisTextEncoding} from "../yuris/adapter.js";
import {realliveNlsOptions, type RealLiveNls} from "../siglus/reallive-adapter.js";
import type {RPGEngine, RuntimeConfiguration, RuntimeContent, RuntimeContentFile} from "./types.js";
import {configurationFailure, digest, exact, logicalPath, object, utf8Compare} from "./validation.js";

type Input = Pick<ConfigureRequest, "files" | "evidence">;
type Fact = Pick<RuntimeContentFile, "logicalKey" | "sha256" | "sizeBytes">;
type Patch = {
  id: string;
  overlayRoot?: string;
  optionRoot?: string;
  optionArchives?: string[];
  optionStartupXp3Path?: string;
  label: string;
  textEncoding?: string;
  optionFontPath?: string;
  optionTextCodepagePath?: string;
  gbkWrappers?: boolean;
};
type ManifestFile = {file: RuntimeContentFile; projectRoot: string; module: string};
type FileIndex = ReadonlyMap<string, RuntimeContentFile>;
export type ProjectLaunchResult = {
  items: {id: string; label: string; configuration: RuntimeConfiguration}[];
  selectedId: string;
};

type OverlayPatchSpec<E extends string = string> = {
  platformId: "bgi" | "shiina" | "catsystem2" | "softpal" | "tyranoscript" | "wolf" | "rpgmaker" | "livemaker" | "qlie" | "n2system" | "ai5win" | "yuris" | "reallive";
  contentKind: "BGI_PROJECT" | "SHIINA_PROJECT" | "CATSYSTEM2_PROJECT" | "SOFTPAL_PROJECT" | "TYRANOSCRIPT_PROJECT" | "WOLF_PROJECT" | "RPG_MAKER_PROJECT" | "LIVEMAKER_PROJECT" | "QLIE_PROJECT" | "N2SYSTEM_PROJECT" | "AI5WIN_PROJECT" | "YURIS_PROJECT" | "REALLIVE_PROJECT";
  coreId: "ethornell" | "openshiina" | "catsystem2_web" | "softpal" | "tyranoscript" | "wolf_web" | "rpgmaker" | "livenyan" | "qlie" | "n2system" | "ai5" | "yuris" | "siglus";
  manifestKind: "BGI_RESOURCE_PATCH" | "SHIINA_RESOURCE_PATCH" | "CATSYSTEM2_RESOURCE_PATCH" | "SOFTPAL_RESOURCE_PATCH" | "TYRANOSCRIPT_RESOURCE_PATCH" | "WOLF_RESOURCE_PATCH" | "RPGMAKER_TRANSLATION_PATCH" | "LIVEMAKER_RESOURCE_PATCH" | "QLIE_RESOURCE_PATCH" | "N2SYSTEM_RESOURCE_PATCH" | "AI5WIN_RESOURCE_PATCH" | "YURIS_RESOURCE_PATCH" | "REALLIVE_RESOURCE_PATCH";
  encodings?: readonly E[];
  encodingOption?: "textEncoding" | "nls";
  fontExtensions?: readonly string[];
  textCodepageBytes?: number;
  supportsGbkWrappers?: boolean;
  verifiedOverlaysOnly?: boolean;
  defaultEncoding?: E;
  maxManifestBytes?: number;
  maxResources?: number;
  supportsConfiguration?: (configuration: RuntimeConfiguration) => boolean;
  resolveProjectRoot: (input: Input, configuration?: RuntimeConfiguration, entryFile?: string) => string | undefined;
};

const entryDir = (kind: RuntimeContent["kind"]) => (_input: Input, configuration?: RuntimeConfiguration, entryFile?: string) => {
  const entry = entryFile ?? (configuration?.content.kind === kind && "entryFile" in configuration.content ? configuration.content.entryFile : undefined);
  return entry === undefined ? undefined : entry.slice(0, entry.lastIndexOf("/") + 1);
};

const bgiOverlaySpec: OverlayPatchSpec<BgiTextEncoding> = {
  platformId: "bgi", contentKind: "BGI_PROJECT", coreId: "ethornell", manifestKind: "BGI_RESOURCE_PATCH",
  encodings: bgiTextEncodings, resolveProjectRoot: entryDir("BGI_PROJECT"),
};
const shiinaOverlaySpec: OverlayPatchSpec<OpenShiinaTextEncoding> = {
  platformId: "shiina", contentKind: "SHIINA_PROJECT", coreId: "openshiina", manifestKind: "SHIINA_RESOURCE_PATCH",
  encodings: openshiinaTextEncodings, resolveProjectRoot: input => shiinaProjectRoot(input.files),
};
const catSystem2OverlaySpec: OverlayPatchSpec<CatSystem2TextEncoding> = {
  platformId: "catsystem2", contentKind: "CATSYSTEM2_PROJECT", coreId: "catsystem2_web", manifestKind: "CATSYSTEM2_RESOURCE_PATCH",
  encodings: catSystem2TextEncodings, fontExtensions: ["ttf", "otf"], textCodepageBytes: catSystem2TextCodepageBytes,
  verifiedOverlaysOnly: true, resolveProjectRoot: input => catSystem2ProjectRoot(input.files),
};
const softpalOverlaySpec: OverlayPatchSpec<"sjis" | "gbk" | "utf8"> = {
  platformId: "softpal", contentKind: "SOFTPAL_PROJECT", coreId: "softpal", manifestKind: "SOFTPAL_RESOURCE_PATCH",
  encodings: ["sjis", "gbk", "utf8"], defaultEncoding: "sjis", resolveProjectRoot: () => "",
};
const tyranoScriptOverlaySpec: OverlayPatchSpec = {
  platformId: "tyranoscript", contentKind: "TYRANOSCRIPT_PROJECT", coreId: "tyranoscript", manifestKind: "TYRANOSCRIPT_RESOURCE_PATCH",
  maxManifestBytes: 8 * 1024 * 1024, maxResources: 50_000, resolveProjectRoot: entryDir("TYRANOSCRIPT_PROJECT"),
};
const wolfOverlaySpec: OverlayPatchSpec<WolfTextEncoding> = {
  platformId: "wolf", contentKind: "WOLF_PROJECT", coreId: "wolf_web", manifestKind: "WOLF_RESOURCE_PATCH",
  encodings: wolfTextEncodings, resolveProjectRoot: input => wolfProjectRoot(input.files),
};
const rpgMakerOverlaySpec: OverlayPatchSpec = {
  platformId: "rpgmaker", contentKind: "RPG_MAKER_PROJECT", coreId: "rpgmaker", manifestKind: "RPGMAKER_TRANSLATION_PATCH",
  supportsConfiguration: configuration => configuration.content.kind === "RPG_MAKER_PROJECT" &&
    (configuration.content.engine === "RPGMV" || configuration.content.engine === "RPGMZ"),
  resolveProjectRoot: entryDir("RPG_MAKER_PROJECT"),
};
const livemakerOverlaySpec: OverlayPatchSpec<LivenyanTextEncoding> = {
  platformId: "livemaker", contentKind: "LIVEMAKER_PROJECT", coreId: "livenyan", manifestKind: "LIVEMAKER_RESOURCE_PATCH",
  encodings: livenyanTextEncodings, fontExtensions: ["ttf", "otf"], textCodepageBytes: livenyanTextCodepageBytes,
  resolveProjectRoot: input => livemakerProjectRoot(input.files),
};
const ai5winOverlaySpec: OverlayPatchSpec<Ai5TextEncoding> = {
  platformId: "ai5win", contentKind: "AI5WIN_PROJECT", coreId: "ai5", manifestKind: "AI5WIN_RESOURCE_PATCH",
  encodings: ai5TextEncodings, fontExtensions: ["ttf", "otf"], textCodepageBytes: catSystem2TextCodepageBytes,
  resolveProjectRoot: () => "",
};
const yurisOverlaySpec: OverlayPatchSpec<YurisTextEncoding> = {
  platformId: "yuris", contentKind: "YURIS_PROJECT", coreId: "yuris", manifestKind: "YURIS_RESOURCE_PATCH",
  encodings: yurisTextEncodings, fontExtensions: ["ttf", "otf"], resolveProjectRoot: () => "",
};
const realliveOverlaySpec: OverlayPatchSpec<RealLiveNls> = {
  platformId: "reallive", contentKind: "REALLIVE_PROJECT", coreId: "siglus", manifestKind: "REALLIVE_RESOURCE_PATCH",
  encodings: realliveNlsOptions, encodingOption: "nls", fontExtensions: ["ttf", "otf"], resolveProjectRoot: () => "",
};
const qlieOverlaySpec: OverlayPatchSpec<QlieTextEncoding> = {
  platformId: "qlie", contentKind: "QLIE_PROJECT", coreId: "qlie", manifestKind: "QLIE_RESOURCE_PATCH",
  encodings: qlieTextEncodings, fontExtensions: ["ttf", "otf"], supportsGbkWrappers: true,
  resolveProjectRoot: input => qlieProjectRoot(input.files),
};
const n2systemOverlaySpec: OverlayPatchSpec<N2SystemTextEncoding> = {
  platformId: "n2system", contentKind: "N2SYSTEM_PROJECT", coreId: "n2system", manifestKind: "N2SYSTEM_RESOURCE_PATCH",
  encodings: n2systemTextEncodings, fontExtensions: ["ttf", "otf"], resolveProjectRoot: input => n2systemProjectRoot(input.files),
};

const overlaySpecs: readonly OverlayPatchSpec[] = [bgiOverlaySpec, shiinaOverlaySpec, catSystem2OverlaySpec, softpalOverlaySpec, tyranoScriptOverlaySpec, wolfOverlaySpec, rpgMakerOverlaySpec, livemakerOverlaySpec, qlieOverlaySpec, n2systemOverlaySpec, ai5winOverlaySpec, yurisOverlaySpec, realliveOverlaySpec];
const overlaySpecByKind = new Map<RuntimeContent["kind"], OverlayPatchSpec>(overlaySpecs.map(spec => [spec.contentKind, spec]));

export function supportsOverlayFontPath(coreId: string, path: unknown): boolean {
  const extensions = overlaySpecs.find(spec => spec.coreId === coreId)?.fontExtensions;
  return !extensions || typeof path === "string" && extensions.some(extension => path.toLowerCase().endsWith(`.${extension}`));
}

export const patchLaunchPlatforms = ["kirikiri", ...overlaySpecs.map(spec => spec.platformId)] as const;
export const patchLaunchContentKinds = ["KIRIKIRI_PROJECT", ...overlaySpecs.map(spec => spec.contentKind)] as const;

export function supportsPatchLaunches(platformId: string, contentKind: RuntimeContent["kind"]): boolean {
  if (platformId === "kirikiri" && contentKind === "KIRIKIRI_PROJECT") {return true;}
  const spec = overlaySpecByKind.get(contentKind);
  return Boolean(spec && spec.platformId === platformId);
}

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
  const patches = discover(input, kirikiriProjectRoot(configuration.content.entryFile), parseKirikiriManifest);
  if (!patches.length) {return {items: [], selectedId: ""};}
  const items = [{id: "original", label: "原版资源", configuration: withKirikiriOverlay(configuration)}];
  items.push(...patches.map(patch => ({id: patch.id, label: patch.label,
    configuration: withKirikiriOverlay(configuration, patch)})));
  return {items, selectedId: resolveKirikiriSelectedId(items, patches, configuration)};
}

function overlayPatchLaunches(spec: OverlayPatchSpec, input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult {
  const {configuration} = input;
  if (configuration.content.kind !== spec.contentKind) {return {items: [], selectedId: ""};}
  if (spec.supportsConfiguration && !spec.supportsConfiguration(configuration)) {return {items: [], selectedId: ""};}
  const projectRoot = spec.resolveProjectRoot(input, configuration);
  const patches = discover(input, projectRoot, (req, files, manifest) => parseOverlayManifest(spec, req, files, manifest));
  const current = configuration.cores?.[spec.coreId]?.options?.overlayRoot;
  if (spec.verifiedOverlaysOnly) {validateVerifiedOverlaySelection(input, projectRoot, patches, current);}
  if (!patches.length) {return {items: [], selectedId: ""};}
  const items = [{id: "original", label: "原版资源", configuration: withOverlayCoreOptions(spec, configuration)}];
  items.push(...patches.map(patch => ({id: patch.id, label: patch.label,
    configuration: withOverlayCoreOptions(spec, configuration, patch)})));
  return {items, selectedId: resolveSelectedId(items, patches, current, configuration)};
}

/** Project Original + Patched launch schemes for overlay-enabled visual novel and RPG projects. */
export const bgiPatchLaunches = (input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult => overlayPatchLaunches(bgiOverlaySpec, input);
export const shiinaPatchLaunches = (input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult => overlayPatchLaunches(shiinaOverlaySpec, input);
export const tyranoScriptPatchLaunches = (input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult => overlayPatchLaunches(tyranoScriptOverlaySpec, input);
export const wolfPatchLaunches = (input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult => overlayPatchLaunches(wolfOverlaySpec, input);
export const rpgMakerPatchLaunches = (input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult => overlayPatchLaunches(rpgMakerOverlaySpec, input);
export const livemakerPatchLaunches = (input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult => overlayPatchLaunches(livemakerOverlaySpec, input);
export const qliePatchLaunches = (input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult => overlayPatchLaunches(qlieOverlaySpec, input);
export const n2systemPatchLaunches = (input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult => overlayPatchLaunches(n2systemOverlaySpec, input);

/** Unified read-only launch-scheme projection across supported patch-overlay project kinds. */
export function projectLaunchOptions(input: Input & {configuration: RuntimeConfiguration}): ProjectLaunchResult {
  if (input.configuration.content.kind === "KIRIKIRI_PROJECT") {return kirikiriPatchLaunches(input);}
  const spec = overlaySpecByKind.get(input.configuration.content.kind);
  return spec ? overlayPatchLaunches(spec, input) : {items: [], selectedId: ""};
}

function selectDefaultPatch(patches: readonly Patch[], launch?: string): Patch | undefined {
  if (launch === "original") {return undefined;}
  if (launch !== undefined) {
    const matched = patches.find(patch => patch.id === launch);
    if (!matched) {configurationFailure("RUNTIME_LAUNCH_REQUIRED", {candidates: JSON.stringify(patches.map(patch => patch.id))});}
    return matched;
  }
  if (patches.length > 1) {
    configurationFailure("RUNTIME_LAUNCH_REQUIRED", {candidates: JSON.stringify(patches.map(patch => patch.id))});
  }
  return patches[0];
}

/** Import may select one proven patch; ambiguity requires an explicit launch choice. */
export function defaultKirikiriPatchOptions(input: Input & {entryFile?: string; launch?: string}):
  {overlayRoot?: string; overlayArchives?: string[]; startupXp3Path?: string} | undefined {
  const projectRoot = input.entryFile === undefined ? undefined : kirikiriProjectRoot(input.entryFile);
  const patches = discover(input, projectRoot, parseKirikiriManifest);
  const patch = selectDefaultPatch(patches, input.launch);
  if (!patch) {return undefined;}
  return {
    ...(patch.optionRoot !== undefined ? {overlayRoot: patch.optionRoot} : {}),
    ...(patch.optionArchives?.length ? {overlayArchives: [...patch.optionArchives]} : {}),
    ...(patch.optionStartupXp3Path !== undefined ? {startupXp3Path: patch.optionStartupXp3Path} : {}),
  };
}

function defaultOverlayPatchOptions<E extends string>(
  spec: OverlayPatchSpec<E>,
  input: Input & {entryFile?: string; launch?: string},
): {textEncoding: E; overlayRoot?: string; overlayFontPath?: string; textCodepagePath?: string; gbkWrappers?: boolean} {
  const projectRoot = spec.resolveProjectRoot(input, undefined, input.entryFile);
  const patches = discover(input, projectRoot, (req, files, manifest) => parseOverlayManifest(spec, req, files, manifest));
  if (spec.verifiedOverlaysOnly) {validateVerifiedOverlaySelection(input, projectRoot, patches);}
  const patch = selectDefaultPatch(patches, input.launch);
  if (!patch) {return {textEncoding: (spec.defaultEncoding ?? "auto") as E};}
  return {
    textEncoding: (patch.textEncoding ?? spec.defaultEncoding ?? "auto") as E,
    overlayRoot: patch.optionRoot!,
    ...(patch.optionFontPath ? {overlayFontPath: patch.optionFontPath} : {}),
    ...(patch.optionTextCodepagePath ? {textCodepagePath: patch.optionTextCodepagePath} : {}),
    ...(patch.gbkWrappers !== undefined ? {gbkWrappers: patch.gbkWrappers} : {}),
  };
}

/** BGI import selects a unique proven patch as default; 0 patches keeps `textEncoding: "auto"`. */
export function defaultBgiPatchOptions(input: Input & {entryFile?: string; launch?: string}): {textEncoding: BgiTextEncoding; overlayRoot?: string; overlayFontPath?: string} {
  return defaultOverlayPatchOptions(bgiOverlaySpec, input);
}

/** ShiinaRio import selects a unique proven patch as default; 0 patches keeps `textEncoding: "auto"`. */
export function defaultShiinaPatchOptions(input: Input & {launch?: string}): {textEncoding: OpenShiinaTextEncoding; overlayRoot?: string; overlayFontPath?: string} {
  return defaultOverlayPatchOptions(shiinaOverlaySpec, input);
}

/** WOLF RPG Editor import selects a unique proven patch as default; 0 patches keeps `textEncoding: "auto"`. */
export function defaultWolfPatchOptions(input: Input & {launch?: string}): {textEncoding: WolfTextEncoding; overlayRoot?: string; overlayFontPath?: string} {
  return defaultOverlayPatchOptions(wolfOverlaySpec, input);
}

/** LiveMaker import selects a unique proven patch as default; 0 patches keeps `textEncoding: "auto"`. */
export function defaultLivemakerPatchOptions(input: Input & {launch?: string}): {textEncoding: LivenyanTextEncoding; overlayRoot?: string; overlayFontPath?: string; textCodepagePath?: string} {
  return defaultOverlayPatchOptions(livemakerOverlaySpec, input);
}

/** QLIE import selects a unique proven patch as default; 0 patches keeps `textEncoding: "auto"`. */
export const defaultQliePatchOptions = (input: Input & {launch?: string}) =>
  defaultOverlayPatchOptions(qlieOverlaySpec, input);
export const defaultN2SystemPatchOptions = (input: Input & {launch?: string}) =>
  defaultOverlayPatchOptions(n2systemOverlaySpec, input);

/** AI5WIN import selects a unique proven patch as default; 0 patches keeps `textEncoding: "auto"`. */
export function defaultAi5winPatchOptions(input: Input & {launch?: string}): {textEncoding: Ai5TextEncoding; overlayRoot?: string; overlayFontPath?: string; textCodepagePath?: string} {
  return defaultOverlayPatchOptions(ai5winOverlaySpec, input);
}

/** YU-RIS import selects a unique proven patch as default; 0 patches keeps `textEncoding: "auto"`. */
export function defaultYurisPatchOptions(input: Input & {launch?: string}): {textEncoding: YurisTextEncoding; overlayRoot?: string; overlayFontPath?: string} {
  return defaultOverlayPatchOptions(yurisOverlaySpec, input);
}

/** RealLive import selects a unique proven patch as default; 0 patches keeps `nls: "auto"`. */
export function defaultRealLivePatchOptions(input: Input & {launch?: string}): {nls: RealLiveNls; overlayRoot?: string; overlayFontPath?: string} {
  const {textEncoding, overlayRoot, overlayFontPath} = defaultOverlayPatchOptions(realliveOverlaySpec, input);
  return {
    nls: textEncoding,
    ...(overlayRoot !== undefined ? {overlayRoot} : {}),
    ...(overlayFontPath !== undefined ? {overlayFontPath} : {}),
  };
}

/** Existing CatSystem2 projects retain automatic engine/text selection when no patch is present. */
export function defaultCatSystem2PatchOptions(input: Input & {launch?: string}) {
  const options = defaultOverlayPatchOptions(catSystem2OverlaySpec, input);
  return options.overlayRoot === undefined ? undefined : options;
}

function validateVerifiedOverlaySelection(input: Input, projectRoot: string | undefined, patches: readonly Patch[], selected?: unknown) {
  const orphan = input.files.find(file => file.logicalKey.startsWith(`${projectRoot ?? ""}.retrom/patches/`) &&
    !patches.some(patch => patch.overlayRoot !== undefined && file.logicalKey.startsWith(`${patch.overlayRoot}/`)));
  if (orphan) {invalid(orphan.logicalKey, "overlay resources require a verified launch manifest");}
  if (selected !== undefined && !patches.some(patch => patch.optionRoot === selected)) {
    invalid(String(selected), "selected overlay requires a verified launch manifest");
  }
}

/** A unique native VN patch shares the same integrity and selection rules. */
export function defaultNativeVnPatchOptions(input: Input & {launch?: string}) {
  return defaultOverlayPatchOptions(softpalOverlaySpec, input);
}

/** TyranoScript import selects a unique proven patch as default; 0 patches keeps empty core options. */
export function defaultTyranoScriptPatchOptions(input: Input & {entryFile?: string; launch?: string}): {overlayRoot: string} | undefined {
  const projectRoot = tyranoScriptOverlaySpec.resolveProjectRoot(input, undefined, input.entryFile);
  const patches = discover(input, projectRoot, (req, files, manifest) => parseOverlayManifest(tyranoScriptOverlaySpec, req, files, manifest));
  const patch = selectDefaultPatch(patches, input.launch);
  return patch ? {overlayRoot: patch.optionRoot!} : undefined;
}

/** RPG Maker MV/MZ import selects a unique proven translation patch as default; 0 patches keeps empty core options. */
export function defaultRpgMakerPatchOptions(input: Input & {entryFile?: string; engine?: RPGEngine; launch?: string}): {overlayRoot: string} | undefined {
  if (input.engine !== "RPGMV" && input.engine !== "RPGMZ") {return undefined;}
  const projectRoot = rpgMakerOverlaySpec.resolveProjectRoot(input, undefined, input.entryFile);
  const patches = discover(input, projectRoot, (req, files, manifest) => parseOverlayManifest(rpgMakerOverlaySpec, req, files, manifest));
  const patch = selectDefaultPatch(patches, input.launch);
  return patch ? {overlayRoot: patch.optionRoot!} : undefined;
}

function sameStringArray(left: unknown, right?: readonly string[]): boolean {
  const a = Array.isArray(left) ? left : [];
  const b = right ?? [];
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function resolveKirikiriSelectedId(
  items: {id: string; label: string; configuration: RuntimeConfiguration}[],
  patches: readonly Patch[],
  configuration: RuntimeConfiguration,
): string {
  const options = configuration.cores?.kirikiri2?.options;
  const currentRoot = typeof options?.overlayRoot === "string" ? options.overlayRoot : undefined;
  const currentArchives = Array.isArray(options?.overlayArchives) && options.overlayArchives.length ? options.overlayArchives : undefined;
  const currentStartup = typeof options?.startupXp3Path === "string" ? options.startupXp3Path : undefined;
  if (currentRoot === undefined && currentArchives === undefined && currentStartup === undefined) {return "original";}
  const active = patches.find(patch => patch.optionRoot === currentRoot &&
    sameStringArray(currentArchives, patch.optionArchives) && patch.optionStartupXp3Path === currentStartup);
  if (active) {return active.id;}
  const descriptor = currentRoot ?? currentStartup ?? (currentArchives ? currentArchives.join(",") : "custom");
  const selectedId = `custom:${descriptor}`;
  items.push({id: selectedId, label: "自定义覆盖目录", configuration: structuredClone(configuration)});
  return selectedId;
}

function resolveSelectedId(
  items: {id: string; label: string; configuration: RuntimeConfiguration}[],
  patches: readonly Patch[],
  current: unknown,
  configuration: RuntimeConfiguration,
): string {
  if (typeof current !== "string") {return "original";}
  const active = patches.find(patch => patch.optionRoot === current);
  if (active) {return active.id;}
  const selectedId = `custom:${current}`;
  items.push({id: selectedId, label: "自定义覆盖目录", configuration: structuredClone(configuration)});
  return selectedId;
}

function discover(
  input: Input,
  projectRoot: string | undefined,
  parse: (input: Input, files: FileIndex, manifest: ManifestFile) => Patch,
): Patch[] {
  const manifests = input.files.flatMap(file => {
    const match = manifestPattern.exec(file.logicalKey);
    if (!match || projectRoot !== undefined && (match[1] ?? "") !== projectRoot) {return [];}
    return [{file, projectRoot: match[1] ?? "", module: match[2]}];
  });
  const roots = projectRoot === undefined ? [...new Set(manifests.map(manifest => manifest.projectRoot))] : [projectRoot];
  if (!manifests.length) {
    if (roots.some(root => input.files.some(file => file.logicalKey.startsWith(`${root}.retrom/patches/`)))) {
      invalid(`${projectRoot ?? ""}.retrom/launches`, "overlay resources require a registered manifest");
    }
    return [];
  }
  if (manifests.length > maximumPatches) {invalid(manifests[0].file.logicalKey, "too many resource patch manifests");}
  manifests.sort((left, right) => utf8Compare(left.file.logicalKey, right.file.logicalKey));
  const files = new Map(input.files.map(file => [file.logicalKey, file]));
  if (files.size !== input.files.length) {invalid(manifests[0].file.logicalKey, "duplicate content paths");}
  const patches = manifests.map(manifest => parse(input, files, manifest));
  const overlayRoots = patches.map(patch => patch.overlayRoot).filter((root): root is string => root !== undefined);
  if (new Set(overlayRoots).size !== overlayRoots.length || new Set(patches.map(patch => patch.id)).size !== patches.length) {
    invalid(manifests[0].file.logicalKey, "duplicate overlay roots");
  }
  for (const root of roots) {
    for (const file of input.files) {
      if (file.logicalKey.startsWith(`${root}.retrom/patches/`) &&
        !patches.some(patch => patch.overlayRoot !== undefined && file.logicalKey.startsWith(`${patch.overlayRoot}/`))) {
        invalid(manifests[0].file.logicalKey, "unregistered overlay resource");
      }
    }
  }
  return patches;
}

function parseJsonManifest(input: Input, file: RuntimeContentFile, maxBytes = manifestBytes): Record<string, unknown> {
  const path = file.logicalKey;
  let value: unknown;
  try {value = JSON.parse(manifestText(input, file, maxBytes));} catch {invalid(path, "invalid JSON");}
  if (!object(value)) {invalid(path, "invalid manifest schema");}
  return value;
}

function parseCommonOverlay(value: Record<string, unknown>, files: FileIndex, {file, projectRoot}: ManifestFile, maxResources = maximumResources) {
  const path = file.logicalKey;
  const overlayRoot = value.overlayRoot;
  if (!logicalPath(overlayRoot) || !overlayRoot.startsWith(`${projectRoot}.retrom/patches/`)) {
    invalid(path, "overlay root must be a safe directory in the same project");
  }
  const optionRoot = overlayRoot.slice(projectRoot.length);
  if (optionRoot.length > 240) {invalid(path, "overlay root exceeds the core option length limit");}
  const resources = factList(value.resources, files, path, maxResources);
  const resourcePaths = new Set(resources.map(resource => resource.logicalKey));
  if (!resources.every(resource => resource.logicalKey.startsWith(`${overlayRoot}/`) &&
    !resource.logicalKey.slice(overlayRoot.length + 1).split("/").some(part => part.toLowerCase() === ".retrom"))) {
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

function parseKirikiriOverlayArchives(raw: unknown, files: FileIndex, projectRoot: string, path: string): string[] | undefined {
  if (raw === undefined) {return undefined;}
  const archives = factList(raw, files, path, 32).map(entry => {
    if (!entry.logicalKey.startsWith(projectRoot)) {invalid(path, "overlayArchives must belong to the same project");}
    const rel = entry.logicalKey.slice(projectRoot.length);
    if (rel.split("/")[0] === ".retrom") {invalid(path, "overlayArchives must reference project archives");}
    return rel;
  });
  try {return kirikiriOverlayArchives(archives);} catch {invalid(path, "invalid overlayArchives");}
}

function parseKirikiriStartupArchive(raw: unknown, files: FileIndex, projectRoot: string, path: string): string | undefined {
  if (raw === undefined) {return undefined;}
  const [startup] = factList([raw], files, path, 1);
  if (!startup.logicalKey.startsWith(projectRoot)) {invalid(path, "startupXp3Path must belong to the same project");}
  const rel = startup.logicalKey.slice(projectRoot.length);
  if (!logicalPath(rel) || rel.length > 240 || rel.split("/")[0] === ".retrom") {invalid(path, "invalid startupXp3Path");}
  return rel;
}

function parseOptionalKirikiriOverlay(value: Record<string, unknown>, files: FileIndex, manifest: ManifestFile) {
  if (value.overlayRoot === undefined && value.resources === undefined) {return undefined;}
  if (value.overlayRoot === undefined || value.resources === undefined) {
    invalid(manifest.file.logicalKey, "overlayRoot and resources must appear together");
  }
  return parseCommonOverlay(value, files, manifest);
}

function parseKirikiriManifest(input: Input, files: FileIndex, manifest: ManifestFile): Patch {
  const value = parseJsonManifest(input, manifest.file), path = manifest.file.logicalKey;
  if (!exact(value, ["kind", "version", "sourceFiles"], ["overlayRoot", "resources", "overlayArchives", "startupXp3Path", "label"]) ||
    value.kind !== "KIRIKIRI_RESOURCE_PATCH" || value.version !== 1) {invalid(path, "invalid manifest schema");}
  validateSourceFiles(value.sourceFiles, files, manifest.projectRoot, path);
  const overlay = parseOptionalKirikiriOverlay(value, files, manifest);
  const optionArchives = parseKirikiriOverlayArchives(value.overlayArchives, files, manifest.projectRoot, path);
  const optionStartupXp3Path = parseKirikiriStartupArchive(value.startupXp3Path, files, manifest.projectRoot, path);
  if (!overlay && !optionArchives && !optionStartupXp3Path) {
    invalid(path, "manifest must declare overlayRoot, overlayArchives, or startupXp3Path");
  }
  const label = parseOptionalLabel(value.label, manifest.module, path);
  const id = overlay?.overlayRoot ?? `${manifest.projectRoot}.retrom/launches/${manifest.module}`;
  return {id, label, ...(overlay ? {overlayRoot: overlay.overlayRoot, optionRoot: overlay.optionRoot} : {}),
    ...(optionArchives ? {optionArchives} : {}),
    ...(optionStartupXp3Path ? {optionStartupXp3Path} : {})};
}

function overlayManifestOptionalFields(spec: OverlayPatchSpec): string[] {
  if (!spec.encodings) {return ["label", "sourceFiles"];}
  return [
    "label", "textEncoding", "fontPath", "sourceFiles",
    ...(spec.textCodepageBytes === undefined ? [] : ["textCodepagePath"]),
    ...(spec.supportsGbkWrappers ? ["gbkWrappers"] : []),
  ];
}

function parseOverlayEncodingOptions(
  spec: OverlayPatchSpec,
  value: Record<string, unknown>,
  files: FileIndex,
  manifest: ManifestFile,
  overlayRoot: string,
  resourcePaths: ReadonlySet<string>,
) {
  const path = manifest.file.logicalKey;
  const textEncoding = parseOptionalEncoding(value.textEncoding, spec.encodings!, path, spec.defaultEncoding);
  const gbkWrappers = spec.supportsGbkWrappers ? parseOptionalBoolean(value.gbkWrappers, path, "gbkWrappers") : undefined;
  const optionFontPath = parseOptionalResourcePath(value.fontPath, overlayRoot, manifest.projectRoot, resourcePaths, path, "fontPath");
  if (optionFontPath && !supportsOverlayFontPath(spec.coreId, optionFontPath)) {
    invalid(path, "fontPath has an unsupported font extension");
  }
  const optionTextCodepagePath = spec.textCodepageBytes === undefined ? undefined :
    parseOptionalResourcePath(value.textCodepagePath, overlayRoot, manifest.projectRoot, resourcePaths, path, "textCodepagePath");
  if (optionTextCodepagePath && files.get(manifest.projectRoot + optionTextCodepagePath)?.sizeBytes !== spec.textCodepageBytes) {
    invalid(path, "textCodepagePath must reference a complete little-endian character table");
  }
  return {textEncoding, ...(optionFontPath ? {optionFontPath} : {}),
    ...(optionTextCodepagePath ? {optionTextCodepagePath} : {}), ...(gbkWrappers !== undefined ? {gbkWrappers} : {})};
}

function parseOverlayManifest(spec: OverlayPatchSpec, input: Input, files: FileIndex, manifest: ManifestFile): Patch {
  const value = parseJsonManifest(input, manifest.file, spec.maxManifestBytes ?? manifestBytes);
  const path = manifest.file.logicalKey;
  if (!exact(value, ["kind", "version", "overlayRoot", "resources"], overlayManifestOptionalFields(spec)) ||
    value.kind !== spec.manifestKind || value.version !== 1) {invalid(path, "invalid manifest schema");}
  const {overlayRoot, optionRoot, resourcePaths} = parseCommonOverlay(value, files, manifest, spec.maxResources ?? maximumResources);
  if (value.sourceFiles !== undefined) {validateSourceFiles(value.sourceFiles, files, manifest.projectRoot, path);}
  const label = parseOptionalLabel(value.label, manifest.module, path);
  if (!spec.encodings) {return {id: overlayRoot, overlayRoot, optionRoot, label};}
  return {id: overlayRoot, overlayRoot, optionRoot, label, ...parseOverlayEncodingOptions(spec, value, files, manifest, overlayRoot, resourcePaths)};
}

function parseOptionalBoolean(raw: unknown, path: string, field: string): boolean | undefined {
  if (raw === undefined) {return undefined;}
  if (typeof raw !== "boolean") {invalid(path, `${field} must be a boolean`);}
  return raw;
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

function parseOptionalEncoding(raw: unknown, allowed: readonly string[], path: string, fallback = "auto"): string {
  if (raw === undefined) {return fallback;}
  if (typeof raw !== "string" || !allowed.includes(raw)) {invalid(path, "invalid textEncoding");}
  return raw;
}

function parseOptionalResourcePath(raw: unknown, overlayRoot: string, projectRoot: string, resourcePaths: ReadonlySet<string>, path: string, field: string): string | undefined {
  if (raw === undefined) {return undefined;}
  if (!logicalPath(raw) || !raw.startsWith(`${overlayRoot}/`) || !resourcePaths.has(raw)) {
    invalid(path, `${field} must reference a listed resource inside overlayRoot`);
  }
  const relative = raw.slice(projectRoot.length);
  if (relative.length > 240) {invalid(path, `${field} exceeds option length limit`);}
  return relative;
}

function manifestText(input: Input, file: RuntimeContentFile, maxBytes = manifestBytes): string {
  const text = input.evidence?.[file.logicalKey]?.text;
  if (!logicalPath(file.logicalKey) || !digest(file.sha256) || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 ||
    file.sizeBytes > maxBytes || typeof text !== "string" || text.length > maxBytes) {
    invalid(file.logicalKey, "manifest requires bounded text evidence");
  }
  const bytes = new TextEncoder().encode(text);
  if (bytes.length !== file.sizeBytes || hashBytes(bytes) !== file.sha256) {
    invalid(file.logicalKey, "manifest evidence does not match immutable file facts");
  }
  return text;
}

function factList(value: unknown, files: FileIndex, manifest: string, maxResources = maximumResources): Fact[] {
  if (!Array.isArray(value) || !value.length || value.length > maxResources) {
    invalid(manifest, `file lists must contain between 1 and ${maxResources} entries`);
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

function withKirikiriOverlay(configuration: RuntimeConfiguration, patch?: Patch): RuntimeConfiguration {
  const result = structuredClone(configuration);
  if (patch) {
    result.cores ??= {};
    result.cores.kirikiri2 ??= {};
    const options = {...result.cores.kirikiri2.options};
    if (patch.optionRoot !== undefined) {options.overlayRoot = patch.optionRoot;} else {delete options.overlayRoot;}
    if (patch.optionArchives?.length) {options.overlayArchives = [...patch.optionArchives];} else {delete options.overlayArchives;}
    if (patch.optionStartupXp3Path !== undefined) {options.startupXp3Path = patch.optionStartupXp3Path;} else {delete options.startupXp3Path;}
    result.cores.kirikiri2.options = options;
  } else if (result.cores?.kirikiri2) {
    const core = result.cores.kirikiri2;
    if (core.options) {
      delete core.options.overlayRoot;
      delete core.options.overlayArchives;
      delete core.options.startupXp3Path;
      if (!Object.keys(core.options).length) {delete core.options;}
    }
    if (!Object.keys(core).length) {delete result.cores.kirikiri2;}
    if (!Object.keys(result.cores).length) {delete result.cores;}
  }
  return result;
}

function withOverlayCoreOptions(spec: OverlayPatchSpec, configuration: RuntimeConfiguration, patch?: Patch): RuntimeConfiguration {
  if (!spec.encodings) {
    return withOverlayRootOnly(spec.coreId, configuration, patch?.optionRoot);
  }
  const encodingKey = spec.encodingOption ?? "textEncoding";
  const result = structuredClone(configuration);
  result.cores ??= {};
  result.cores[spec.coreId] ??= {};
  const options = {...result.cores[spec.coreId].options};
  if (patch) {
    options[encodingKey] = patch.textEncoding ?? spec.defaultEncoding ?? "auto";
    options.overlayRoot = patch.optionRoot!;
    if (patch.optionFontPath) {options.overlayFontPath = patch.optionFontPath;}
    else {delete options.overlayFontPath;}
    if (patch.optionTextCodepagePath) {options.textCodepagePath = patch.optionTextCodepagePath;}
    else {delete options.textCodepagePath;}
    if (spec.supportsGbkWrappers) {
      if (patch.gbkWrappers !== undefined) {options.gbkWrappers = patch.gbkWrappers;}
      else {delete options.gbkWrappers;}
    }
  } else {
    options[encodingKey] = spec.defaultEncoding ?? "auto";
    delete options.overlayRoot;
    delete options.overlayFontPath;
    delete options.textCodepagePath;
    if (spec.supportsGbkWrappers) {delete options.gbkWrappers;}
  }
  result.cores[spec.coreId].options = options;
  return result;
}

function withOverlayRootOnly(coreId: string, configuration: RuntimeConfiguration, overlayRoot?: string): RuntimeConfiguration {
  const result = structuredClone(configuration);
  if (overlayRoot !== undefined) {
    result.cores ??= {};
    result.cores[coreId] ??= {};
    result.cores[coreId].options ??= {};
    result.cores[coreId].options.overlayRoot = overlayRoot;
  } else if (result.cores?.[coreId]) {
    const core = result.cores[coreId];
    if (core.options) {
      delete core.options.overlayRoot;
      if (!Object.keys(core.options).length) {delete core.options;}
    }
    if (!Object.keys(core).length) {delete result.cores[coreId];}
    if (!Object.keys(result.cores).length) {delete result.cores;}
  }
  return result;
}

function invalid(manifest: string, reason: string): never {
  configurationFailure("RUNTIME_PATCH_MANIFEST_INVALID", {manifest, reason});
}
