import {rpgPluginScenarioPath} from "./rpg-plugin-paths.js";
import {pspProjectEntry} from "./psp-content.js";
import {kirikiriEngineArguments} from "../kirikiri/arguments.js";
import {kirikiriOverlayArchives} from "../kirikiri/overlays.js";
import {kirikiriProjectRoot} from "./kirikiri-entry.js";
import {supportsOverlayFontPath} from "./kirikiri-patches.js";
import {catSystem2TextCodepageBytes} from "../catsystem2/options.js";
import {catSystem2DerivedMediaDir} from "../catsystem2/media.js";
import {livenyanTextCodepageBytes} from "../livenyan/encodings.js";
import {livenyanDerivedMediaDir} from "../livenyan/media.js";
import {majiroDerivedMediaDir} from "../majiro/media.js";
import {renpyDerivedMediaDir} from "../renpy/media.js";
import {projectProviderManifest} from "../provider/manifest.js";
import {validateTargetOptionsAgainstSchema} from "../provider/module-api.js";
import type {RuntimeCapabilitiesV1, TargetOptionsV1} from "../provider/module-api.js";
import type {ResourceKind, TargetDeclaration} from "../provider/declarations.js";
import {resolveRuntimeTarget} from "./catalog.js";
import {thomsonModelOptions} from "./thomson.js";
import {validateSiglusOptions} from "./siglus.js";
import {catSystem2ProjectRoot, livemakerProjectRoot, majiroProjectRoot, n2systemProjectRoot, nexasProjectRoot, parseRuntimeConfiguration, qlieProjectRoot, shiinaProjectRoot, validateConfigurationFiles, wolfProjectRoot} from "./configuration.js";
import {arcadeDependencies, configuredMachine, type ArcadeCatalog, type ArchiveMember} from "./arcade.js";
import {arcadeMedia, requireArcadeMedia, type CHDHeaders} from "./arcade-media.js";
import {arcadeBIOSRequirements, resolveBIOSRequirements, type FirmwareEvidence} from "./bios.js";
import {flycastDependencies, requireFlycastDependencies, type FlycastMachine} from "./flycast-arcade.js";
import {arcadeCRCWarnings, type CRCWarning} from "./arcade-crc.js";
import {arcadeMissingROMMembers, type MissingROMMember} from "./arcade-completeness.js";
import {contentHash, restorability} from "./identity.js";
import {canonicalJsonBytes} from "../provider/contract.js";
import type {RuntimeContentFile, RuntimeDirectory, RuntimeIdentity, ResourcePlan, RuntimeConfiguration, SaveContext} from "./types.js";
import {configurationFailure, digest, exact, identifier, isRuntimeOverlayPath, logicalPath, object} from "./validation.js";

export type PrepareRuntimeRequest = {
  directory: RuntimeDirectory;
  config: unknown;
  files: RuntimeContentFile[];
  coreId?: string;
  /** Frozen Save extinfo; resource locators and authorization remain host-owned. */
  savedContext?: unknown;
  /** Indexed at Provider build/startup, never recomputed by a Range or list request. */
  fingerprints: Readonly<Record<string, string>>;
  archives?: Readonly<Record<string, readonly ArchiveMember[]>>;
  arcadeCatalog?: ArcadeCatalog;
  chdHeaders?: CHDHeaders;
  flycastCatalog?: readonly FlycastMachine[];
  cueFiles?: string[];
  gdiFiles?: string[];
  dosEntries?: readonly string[];
  firmwareEvidence?: FirmwareEvidence;
  providerCapabilities?: RuntimeCapabilitiesV1;
  translation?: {logicalKey: string; sizeBytes: number; sha256: string};
};

export type ContentBIOSRequest = Pick<PrepareRuntimeRequest,
  "directory" | "config" | "files" | "coreId" | "archives" | "arcadeCatalog" | "chdHeaders" | "firmwareEvidence" | "flycastCatalog">;

/** Review eligibility inspects required content without changing launch preparation. */
export function contentBIOSRequirements(request: ContentBIOSRequest) {
  const config = parseRuntimeConfiguration(request.config), selectedCore = selectedRuntimeCore(request);
  contentHash(request.files, "TREE");
  if (config.content.kind === "RPG_MAKER_PROJECT") {validateConfigurationFiles(config, request.files);}
  const entry = "entryFile" in config.content ? config.content.entryFile : null;
  if (entry !== null && !request.files.some(file => file.logicalKey === entry)) {
    configurationFailure("RUNTIME_ENTRY_MISSING");
  }
  const {binding, target} = resolveRuntimeTarget(request.directory.platformId, selectedCore, config.content);
  let biosSets: string[] = [];
  let missingRomMembers: MissingROMMember[] = [];
  if (config.content.kind === "ARCADE") {
    if (!request.arcadeCatalog || !request.archives) {configurationFailure("RUNTIME_ARCADE_CATALOG_UNAVAILABLE");}
    const dependencies = arcadeDependencies(selectedCore, config, request.files, request.archives, request.arcadeCatalog);
    requireArcadeMedia(arcadeMedia(selectedCore, config, request.files, request.arcadeCatalog, request.chdHeaders));
    biosSets = dependencies.biosSets;
    missingRomMembers = arcadeMissingROMMembers(selectedCore, config, request.files, request.archives, request.arcadeCatalog);
    if (dependencies.missingParents.length && !missingRomMembers.length) {configurationFailure("RUNTIME_PARENT_MISSING");}
  }
  const crcWarnings = target.contentRequirements?.kind === "FLYCAST_CARTRIDGE" && entry
    ? (() => {const dependencies = flycastDependencies(target.contentRequirements.platform, selectedCore, config,
      request.files, request.flycastCatalog, request.archives); requireFlycastDependencies(dependencies); return dependencies.crcWarnings;})()
    : request.arcadeCatalog && request.archives ? arcadeCRCWarnings(selectedCore, config, request.files, request.archives, request.arcadeCatalog) : [];
  return {biosRequirements: [...resolveBIOSRequirements({providerId: binding.providerId, targetId: binding.targetId,
    config, files: request.files, firmwareEvidence: request.firmwareEvidence}),
    ...(request.arcadeCatalog ? arcadeBIOSRequirements(selectedCore, request.arcadeCatalog, biosSets) : [])],
    crcWarnings, missingRomMembers};
}

/** Resolve frozen save facts before any content-specific host reads or resource assembly. */
export function resolveSavedRuntimeRequest<T extends PrepareRuntimeRequest>(request: T): T {
  if (request.savedContext === undefined) {return request;}
  const saved = savedContext(request.savedContext);
  if (request.coreId !== undefined && request.coreId !== saved.coreId) {configurationFailure("CORE_UNAVAILABLE");}
  try {selectedRuntimeCore({...request, coreId: saved.coreId});}
  catch {configurationFailure("CORE_UNAVAILABLE");}
  const current = parseRuntimeConfiguration(request.config);
  let content: RuntimeConfiguration["content"];
  try {content = parseRuntimeConfiguration({content: saved.content}).content;}
  catch {configurationFailure("RUNTIME_SAVED_CONTEXT_INVALID");}
  const {provider, target} = resolveRuntimeTarget(request.directory.platformId, saved.coreId, content);
  const project = !["SINGLE_FILE", "DOS_BUNDLE", "ARCADE"].includes(content.kind);
  const romHash = contentHash(request.files, project || request.files.length !== 1 ? "TREE" : "FILE");
  const declaration = projectProviderManifest({...provider, targets: [target]}).targets[0];
  const result = restorability({gameAvailable: true, saveAvailable: true, context: saved as SaveContext,
    current: {coreId: saved.coreId, providerId: provider.providerId, targetId: target.id,
      coreFingerprint: request.fingerprints[`${provider.providerId}/${target.id}`], romHash},
    readFormats: declaration.checkpoint?.readFormats ?? []});
  if (!result.restorable) {configurationFailure(result.reason);}
  let options: TargetOptionsV1;
  try {options = validateTargetOptionsAgainstSchema(saved.runtimeOptions, target.targetOptionsSchema);}
  catch {configurationFailure("RUNTIME_SAVED_CONTEXT_INVALID");}
  // A raw single-file identity permits a rename; a tree identity remains path-sensitive.
  if (!project && request.files.length === 1 && "entryFile" in content) {
    content = {...content, entryFile: request.files[0].logicalKey};
  }
  const config: RuntimeConfiguration = {content, cores: {[saved.coreId]: {
    ...current.cores?.[saved.coreId], options, romSet: saved.romSet,
  }}};
  const normalized = {...request, config, coreId: saved.coreId, savedContext: undefined};
  const actualOptions = prepareTargetOptions(config, target, saved.coreId, request.files);
  if (String(canonicalJsonBytes(actualOptions)) !== String(canonicalJsonBytes(options))) {
    configurationFailure("RUNTIME_SAVED_CONTEXT_INVALID");
  }
  return normalized;
}

function savedContext(value: unknown): SaveContext {
  const saved = value;
  if (!object(saved) || !exact(saved, ["coreId", "providerId", "targetId", "coreFingerprint", "romHash",
    "checkpointFormat", "content", "runtimeOptions"], ["romSet"]) || !identifier(saved.coreId) || !identifier(saved.providerId) ||
    !identifier(saved.targetId) || !digest(saved.coreFingerprint) || !digest(saved.romHash) ||
    typeof saved.checkpointFormat !== "string" || !object(saved.runtimeOptions) ||
    saved.romSet !== undefined && (typeof saved.romSet !== "string" || !/^[a-z0-9_]{1,128}$/u.test(saved.romSet))) {configurationFailure("RUNTIME_SAVED_CONTEXT_INVALID");}
  return saved as SaveContext;
}

function prepareIdentity(request: PrepareRuntimeRequest) {
  request = resolveSavedRuntimeRequest(request);
  const config = parseRuntimeConfiguration(request.config);
  const directory = request.directory, selectedCore = selectedRuntimeCore(request);
  validateConfigurationFiles(config, request.files);
  validateConfiguredOptions(directory.platformId, config, request.files);
  const {binding, provider, target} = resolveRuntimeTarget(directory.platformId, selectedCore, config.content);
  const fingerprint = request.fingerprints[`${provider.providerId}/${target.id}`];
  if (!digest(fingerprint)) {configurationFailure("RUNTIME_IMPLEMENTATION_UNAVAILABLE");}
  const targetOptions = prepareTargetOptions(config, target, selectedCore, request.files);
  const project = !["SINGLE_FILE", "DOS_BUNDLE", "ARCADE"].includes(config.content.kind);
  const romHash = contentHash(request.files, project || request.files.length !== 1 ? "TREE" : "FILE");
  const declaration = projectProviderManifest({...provider, targets: [target]}).targets[0];
  const identity: RuntimeIdentity = {coreId: binding.coreId, providerId: binding.providerId, targetId: binding.targetId,
    coreFingerprint: fingerprint, romHash};
  return {config, selectedCore, binding, target, targetOptions, declaration, identity};
}

export function prepareRuntime(request: PrepareRuntimeRequest) {
  request = resolveSavedRuntimeRequest(request);
  const {config, selectedCore, binding, target, targetOptions, declaration, identity} = prepareIdentity(request);
  const {crcWarnings, flycast, dependencies, media} = prepareContent(request, config, selectedCore, target);
  const entryKey = "entryFile" in config.content ? config.content.entryFile : null;
  const entry = request.files.find(file => file.logicalKey === entryKey);
  return {...identity, config, targetOptions, dependencies,
    ...(target.romSetSelection && entry ? {romSet: configuredMachine(selectedCore, config, entry.name)} : {}),
    crcWarnings,
    biosRequirements: [...resolveBIOSRequirements({providerId: binding.providerId, targetId: binding.targetId, config,
      files: request.files, firmwareEvidence: request.firmwareEvidence}),
      ...(request.arcadeCatalog ? arcadeBIOSRequirements(selectedCore, request.arcadeCatalog, dependencies.biosSets) : [])], checkpoint: declaration.checkpoint, capabilities: request.providerCapabilities ?? declaration.capabilities,
    resources: [...contentResources(config, target, selectedCore, targetOptions, request.files, request.cueFiles, request.gdiFiles, flycast),
      ...translationResourcePlan(target, targetOptions, request.translation),
      ...(media?.mediaFiles.length ? [{role: "media", kind: "EXTERNAL_FILE_SET" as const, ordinal: 0,
        files: media.mediaFiles, paths: media.mediaPaths}] : [])]};
}

function prepareContent(request: PrepareRuntimeRequest, config: RuntimeConfiguration, selectedCore: string, target: TargetDeclaration) {
  let crcWarnings: CRCWarning[] = [];
  const flycast = target.contentRequirements?.kind === "FLYCAST_CARTRIDGE"
    ? flycastDependencies(target.contentRequirements.platform, selectedCore, config, request.files, request.flycastCatalog, request.archives) : null;
  if (flycast) {requireFlycastDependencies(flycast); crcWarnings = flycast.crcWarnings;}
  if (config.content.kind === "DOS_BUNDLE" && config.content.entryPath !== undefined &&
    !request.dosEntries?.includes(config.content.entryPath)) {configurationFailure("RUNTIME_DOS_ENTRY_INVALID");}
  let dependencies = {parentFiles: [] as string[], missingParents: [] as string[], biosSets: [] as string[]};
  let media: ReturnType<typeof arcadeMedia> | undefined;
  if (config.content.kind === "ARCADE") {
    if (!request.arcadeCatalog || !request.archives) {configurationFailure("RUNTIME_ARCADE_CATALOG_UNAVAILABLE");}
    dependencies = arcadeDependencies(selectedCore, config, request.files, request.archives, request.arcadeCatalog);
    media = arcadeMedia(selectedCore, config, request.files, request.arcadeCatalog, request.chdHeaders);
    requireArcadeMedia(media);
    crcWarnings = arcadeCRCWarnings(selectedCore, config, request.files, request.archives, request.arcadeCatalog);
    if (dependencies.missingParents.length) {configurationFailure("RUNTIME_PARENT_MISSING", {parents: dependencies.missingParents.join(",")});}
  }
  if (flycast) {dependencies = {parentFiles: flycast.parentFiles, missingParents: flycast.missingParents, biosSets: []};}
  return {crcWarnings, flycast, dependencies, media};
}

function prepareTargetOptions(config: RuntimeConfiguration, target: TargetDeclaration, coreId: string,
  files: readonly RuntimeContentFile[]): TargetOptionsV1 {
  let options = {...config.cores?.[coreId]?.options};
  validateOverlayOptions(config, target, options, files);
  if (target.id === "theodore" && "entryFile" in config.content) {
    options = thomsonModelOptions(options, config.content.entryFile, files);
  }
  if (target.id === "ppsspp") {options.projectEntryPath = pspProjectEntry(config, files);}
  if (target.id === "dosbox-pure") {
    if (config.content.kind !== "DOS_BUNDLE") {configurationFailure();}
    options.dosEntryPath = config.content.entryPath ?? null;
  } else if (target.adapterId.startsWith("emulatorjs")) {options.dosEntryPath = null;}
  if (target.id === "kirikiri2-kag") {
    options = prepareKirikiriOptions(config, options, files);
  }
  validateSiglusOptions(config, target, options, files);
  if (target.romSetSelection?.driver === "MACHINE_OPTION") {
    const key = "entryFile" in config.content ? config.content.entryFile : "";
    const name = files.find(file => file.logicalKey === key)?.name;
    if (!name) {configurationFailure("RUNTIME_ENTRY_MISSING");}
    options.machine = configuredMachine(coreId, config, name);
  }
  try {return validateTargetOptionsAgainstSchema(options, target.targetOptionsSchema);}
  catch {configurationFailure("RUNTIME_OPTIONS_INVALID", {coreId});}
}

type OverlayValidationSpec = {
  coreId: string;
  contentKind: RuntimeConfiguration["content"]["kind"];
  resolveRoot: (config: RuntimeConfiguration, files: readonly RuntimeContentFile[]) => string;
  textCodepageBytes?: number;
};

function entryDirRoot(config: RuntimeConfiguration): string {
  return "entryFile" in config.content ? config.content.entryFile.slice(0, config.content.entryFile.lastIndexOf("/") + 1) : "";
}

const overlayValidationSpecs: Readonly<Record<string, OverlayValidationSpec>> = {
  softpal: {coreId: "softpal", contentKind: "SOFTPAL_PROJECT", resolveRoot: () => ""},
  bgi: {
    coreId: "ethornell",
    contentKind: "BGI_PROJECT",
    resolveRoot: config => {
      if (config.content.kind !== "BGI_PROJECT" || !/(?:^|\/)system\.arc$/iu.test(config.content.entryFile)) {
        configurationFailure("RUNTIME_ENTRY_INVALID");
      }
      return entryDirRoot(config);
    },
  },
  shiina: {coreId: "openshiina", contentKind: "SHIINA_PROJECT", resolveRoot: (_c, files) => shiinaProjectRoot(files)},
  wolf: {coreId: "wolf_web", contentKind: "WOLF_PROJECT", resolveRoot: (_c, files) => wolfProjectRoot(files)},
  tyranoscript: {coreId: "tyranoscript", contentKind: "TYRANOSCRIPT_PROJECT", resolveRoot: entryDirRoot},
  "rpgmaker-mv": {coreId: "rpgmaker", contentKind: "RPG_MAKER_PROJECT", resolveRoot: entryDirRoot},
  "rpgmaker-mz": {coreId: "rpgmaker", contentKind: "RPG_MAKER_PROJECT", resolveRoot: entryDirRoot},
  livemaker: {coreId: "livenyan", contentKind: "LIVEMAKER_PROJECT", resolveRoot: (_c, files) => livemakerProjectRoot(files), textCodepageBytes: livenyanTextCodepageBytes},
  qlie: {coreId: "qlie", contentKind: "QLIE_PROJECT", resolveRoot: (_c, files) => qlieProjectRoot(files)},
  n2system: {coreId: "n2system", contentKind: "N2SYSTEM_PROJECT", resolveRoot: (_c, files) => n2systemProjectRoot(files)},
  majiro: {coreId: "majiro", contentKind: "MAJIRO_PROJECT", resolveRoot: (_c, files) => majiroProjectRoot(files)},
  nexas: {coreId: "opennexas", contentKind: "NEXAS_PROJECT", resolveRoot: (_c, files) => nexasProjectRoot(files)},
  ai5: {coreId: "ai5", contentKind: "AI5WIN_PROJECT", resolveRoot: () => "", textCodepageBytes: catSystem2TextCodepageBytes},
  yuris: {coreId: "yuris", contentKind: "YURIS_PROJECT", resolveRoot: () => ""},
  reallive: {coreId: "siglus", contentKind: "REALLIVE_PROJECT", resolveRoot: () => ""},
};

function validateOverlayOptions(config: RuntimeConfiguration, target: TargetDeclaration,
  options: TargetOptionsV1, files: readonly RuntimeContentFile[]) {
  if (target.id === "catsystem2") {validateCatSystem2OverlayOptions(config, options, files); return;}
  const spec = overlayValidationSpecs[target.id];
  if (!spec) {return;}
  if (config.content.kind !== spec.contentKind) {configurationFailure("RUNTIME_ENTRY_INVALID");}
  const root = spec.resolveRoot(config, files);
  validateOverlayPathOptions(spec.coreId, root, options, files);
  if (spec.textCodepageBytes !== undefined) {validateTextCodepageOption(spec.coreId, root, options, files, spec.textCodepageBytes);}
}

function validateCatSystem2OverlayOptions(config: RuntimeConfiguration, options: TargetOptionsV1,
  files: readonly RuntimeContentFile[]) {
  if (config.content.kind !== "CATSYSTEM2_PROJECT") {configurationFailure("RUNTIME_ENTRY_INVALID");}
  const root = catSystem2ProjectRoot(files);
  validateOverlayPathOptions("catsystem2_web", root, options, files);
  validateTextCodepageOption("catsystem2_web", root, options, files, catSystem2TextCodepageBytes);
  if (options.enginePath !== undefined && (typeof options.enginePath !== "string" ||
    isRuntimeOverlayPath(options.enginePath) || !/\.exe$/iu.test(options.enginePath) ||
    !files.some(file => file.logicalKey === root + options.enginePath))) {
    configurationFailure("RUNTIME_OPTIONS_INVALID", {coreId: "catsystem2_web"});
  }
  if (typeof options.overlayRoot === "string" && !options.overlayRoot.startsWith(".retrom/patches/")) {
    configurationFailure("RUNTIME_OPTIONS_INVALID", {coreId: "catsystem2_web"});
  }
}

function validateTextCodepageOption(coreId: string, root: string, options: TargetOptionsV1, files: readonly RuntimeContentFile[], expectedBytes: number) {
  if (options.textCodepagePath === undefined) {return;}
  if (typeof options.overlayRoot !== "string" || typeof options.textCodepagePath !== "string" ||
    !options.textCodepagePath.startsWith(`${options.overlayRoot}/`) ||
    !files.some(file => file.logicalKey === root + options.textCodepagePath && file.sizeBytes === expectedBytes)) {
    configurationFailure("RUNTIME_OPTIONS_INVALID", {coreId});
  }
}

function validateOverlayPathOptions(coreId: string, root: string, options: TargetOptionsV1, files: readonly RuntimeContentFile[]) {
  if (options.overlayRoot !== undefined) {
    if (typeof options.overlayRoot !== "string" ||
      (isRuntimeOverlayPath(options.overlayRoot) && !options.overlayRoot.startsWith(".retrom/patches/")) ||
      !files.some(file => file.logicalKey.startsWith(`${root}${options.overlayRoot as string}/`))) {
      configurationFailure("RUNTIME_OPTIONS_INVALID", {coreId});
    }
  }
  if (options.overlayFontPath !== undefined) {
    if (typeof options.overlayRoot !== "string" || typeof options.overlayFontPath !== "string" ||
      !supportsOverlayFontPath(coreId, options.overlayFontPath) ||
      !options.overlayFontPath.startsWith(`${options.overlayRoot}/`) ||
      !files.some(file => file.logicalKey === `${root}${options.overlayFontPath as string}`)) {
      configurationFailure("RUNTIME_OPTIONS_INVALID", {coreId});
    }
  }
}

function prepareKirikiriOptions(config: RuntimeConfiguration, options: TargetOptionsV1, files: readonly RuntimeContentFile[]): TargetOptionsV1 {
  if (config.content.kind !== "KIRIKIRI_PROJECT") {configurationFailure();}
  const root = kirikiriProjectRoot(config.content.entryFile);
  const available = new Set(files.map(file => file.logicalKey));
  try {
    kirikiriEngineArguments(options.engineArguments);
    if (kirikiriOverlayArchives(options.overlayArchives).some(path => !available.has(root + path))) {throw new Error();}
    if (options.startupXp3Path !== undefined && options.startupXp3Path !== null &&
      (typeof options.startupXp3Path !== "string" || !logicalPath(options.startupXp3Path) || !available.has(root + options.startupXp3Path))) {
      throw new Error();
    }
  }
  catch {configurationFailure("RUNTIME_OPTIONS_INVALID", {coreId: "kirikiri2"});}
  if (typeof options.startupXp3Path === "string") {return options;}
  // A root startup script is the engine default; any other entry is selected explicitly.
  const relative = projectPaths([config.content.entryFile], config.content.entryFile, root);
  const startup = relative[config.content.entryFile];
  return {...options, startupXp3Path: /^startup\.tjs$/iu.test(startup) ? null : startup};
}

function translationResourcePlan(
  target: TargetDeclaration,
  targetOptions: TargetOptionsV1,
  translation?: {logicalKey: string; sizeBytes: number; sha256: string},
): ResourcePlan[] {
  if (!translation || typeof targetOptions.overlayRoot === "string") {return [];}
  if (!target.inputs.some(input => input.role === "translation" && input.kind === "ROM_BLOB")) {return [];}
  if (!logicalPath(translation.logicalKey) || !digest(translation.sha256) ||
    !Number.isSafeInteger(translation.sizeBytes) || translation.sizeBytes < 1 || translation.sizeBytes > 64 * 1024 * 1024) {
    configurationFailure("RUNTIME_TRANSLATION_INVALID");
  }
  return [{role: "translation", kind: "ROM_BLOB", ordinal: 0, files: [translation.logicalKey]}];
}

function contentResources(config: RuntimeConfiguration, target: TargetDeclaration, coreId: string, targetOptions: TargetOptionsV1,
  files: readonly RuntimeContentFile[], cueFiles?: readonly string[], gdiFiles?: readonly string[],
  flycast?: ReturnType<typeof flycastDependencies> | null): ResourcePlan[] {
  const game = target.inputs.find(input => input.role === "game");
  if (!game) {configurationFailure("RUNTIME_DECLARATION_INVALID");}
  const parent = config.cores?.[coreId]?.parentFiles ?? [];
  const pspProject = target.id === "ppsspp" && pspProjectEntry(config, files) !== null;
  const overlayRoot = typeof targetOptions.overlayRoot === "string" ? targetOptions.overlayRoot : undefined;
  const resources: ResourcePlan[] = [gameResource(game.kind, config, files, pspProject, overlayRoot)];
  arcadeResourcePath(resources[0], config, target, coreId, files);
  if (game.kind === "NATIVE_WEB" || game.kind === "ISOLATED_WEB") {
    const bridges = target.assetPaths.filter(path => path.endsWith("/bridge.js"));
    if (bridges.length !== 1) {configurationFailure("RUNTIME_DECLARATION_INVALID");}
    resources[0].bridgeAssetPath = bridges[0];
  }
  resources.push(...discSheetResourcePlans(config, target, files, cueFiles, gdiFiles));
  resources.push(...lavaxResourcePlans(config, target, files));
  if (flycast) {
    resources.push(...flycastResourcePlans(flycast, files));
    return resources;
  }
  if (parent.length > 0) {
    const input = target.inputs.find(item => item.role === "parent");
    if (!input || input.kind !== "EXTERNAL_FILE_SET") {configurationFailure("RUNTIME_PARENT_INVALID");}
    resources.push({role: "parent", kind: "EXTERNAL_FILE_SET", ordinal: 0, files: parent,
      paths: Object.fromEntries(parent.map(key => [key, files.find(file => file.logicalKey === key)!.name.split("/").at(-1)!.toLowerCase()]))});
  }
  return resources;
}

function discSheetResourcePlans(config: RuntimeConfiguration, target: TargetDeclaration,
  files: readonly RuntimeContentFile[], cueFiles?: readonly string[], gdiFiles?: readonly string[]): ResourcePlan[] {
  if (config.content.kind !== "SINGLE_FILE") {return [];}
  const entryFile = config.content.entryFile;
  const entry = files.find(file => file.logicalKey === entryFile);
  const lower = entry?.name.toLowerCase();
  const sheet = lower?.endsWith(".cue") ? "cue" : lower?.endsWith(".gdi") ? "gdi" : null;
  if (!sheet) {return [];}
  if (!target.inputs.some(input => input.role === "game-files")) {configurationFailure("RUNTIME_CONTENT_UNSUPPORTED");}
  const explicit = sheet === "cue" ? cueFiles : gdiFiles;
  const others = explicit ? [...explicit] : files.filter(file => file.logicalKey !== entryFile).map(file => file.logicalKey);
  if (others.some(key => !files.some(file => file.logicalKey === key) || key === entryFile)) {
    configurationFailure(sheet === "cue" ? "RUNTIME_CUE_INVALID" : "RUNTIME_GDI_INVALID");
  }
  return others.length ? [{role: "game-files", kind: "EXTERNAL_FILE_SET", ordinal: 0, files: others,
    paths: projectPaths(others, entryFile)}] : [];
}

function lavaxResourcePlans(config: RuntimeConfiguration, target: TargetDeclaration,
  files: readonly RuntimeContentFile[]): ResourcePlan[] {
  if (target.id !== "lavaxemu" || config.content.kind !== "SINGLE_FILE") {return [];}
  const entryFile = config.content.entryFile;
  if (!target.inputs.some(input => input.role === "game-files")) {configurationFailure("RUNTIME_CONTENT_UNSUPPORTED");}
  const others = files
    .filter(file => file.logicalKey !== entryFile && !isRuntimeOverlayPath(file.logicalKey))
    .map(file => file.logicalKey);
  if (!others.length) {return [];}
  const entryDir = entryFile.slice(0, entryFile.lastIndexOf("/") + 1);
  const root = others.every(key => key.startsWith(entryDir)) ? entryDir : "";
  return [{role: "game-files", kind: "EXTERNAL_FILE_SET", ordinal: 0, files: others,
    paths: projectPaths(others, entryFile, root)}];
}

function flycastResourcePlans(flycast: ReturnType<typeof flycastDependencies>, files: readonly RuntimeContentFile[]): ResourcePlan[] {
  const keys = [...flycast.parentFiles, ...flycast.mediaFiles];
  return keys.length ? [{role: "game-files", kind: "EXTERNAL_FILE_SET", ordinal: 0, files: keys,
    paths: {...Object.fromEntries(flycast.parentFiles.map(key => [key, files.find(file => file.logicalKey === key)!.name.split("/").at(-1)!.toLowerCase()])),
      ...flycast.mediaPaths}}] : [];
}

function arcadeResourcePath(resource: ResourcePlan, config: RuntimeConfiguration, target: TargetDeclaration,
  coreId: string, files: readonly RuntimeContentFile[]) {
  if (config.content.kind !== "ARCADE" || target.romSetSelection?.driver !== "CONTENT_BASENAME") {return;}
  const key = config.content.entryFile, name = files.find(file => file.logicalKey === key)?.name;
  if (!name) {configurationFailure("RUNTIME_ENTRY_MISSING");}
  resource.paths = {[key]: `${configuredMachine(coreId, config, name)}.zip`};
}

function gameProjectRoot(content: RuntimeConfiguration["content"], files: readonly RuntimeContentFile[]): string {
  if (content.kind === "CATSYSTEM2_PROJECT") {return catSystem2ProjectRoot(files);}
  if (!("entryFile" in content)) {
    if (content.kind === "SHIINA_PROJECT") {return shiinaProjectRoot(files);}
    if (content.kind === "WOLF_PROJECT") {return wolfProjectRoot(files);}
    if (content.kind === "LIVEMAKER_PROJECT") {return livemakerProjectRoot(files);}
    if (content.kind === "QLIE_PROJECT") {return qlieProjectRoot(files);}
    if (content.kind === "N2SYSTEM_PROJECT") {return n2systemProjectRoot(files);}
    if (content.kind === "MAJIRO_PROJECT") {return majiroProjectRoot(files);}
    if (content.kind === "NEXAS_PROJECT") {return nexasProjectRoot(files);}
    return "";
  }
  return content.kind === "KIRIKIRI_PROJECT" ? kirikiriProjectRoot(content.entryFile)
    : content.entryFile.slice(0, content.entryFile.lastIndexOf("/") + 1);
}

const derivedMediaDirByContentKind: Partial<Record<RuntimeConfiguration["content"]["kind"], string>> = {
  LIVEMAKER_PROJECT: livenyanDerivedMediaDir,
  RENPY_PROJECT: renpyDerivedMediaDir,
  MAJIRO_PROJECT: majiroDerivedMediaDir,
  CATSYSTEM2_PROJECT: catSystem2DerivedMediaDir,
};

function includeProjectFile(
  content: RuntimeConfiguration["content"],
  logicalKey: string,
  root: string,
  activeOverlay: string | null,
): boolean {
  if (logicalKey.startsWith(root)) {
    const rel = logicalKey.slice(root.length);
    if (!isRuntimeOverlayPath(rel)) {return true;}
    if (activeOverlay !== null && rel.startsWith(activeOverlay) && !isRuntimeOverlayPath(rel.slice(activeOverlay.length))) {
      return true;
    }
    const mediaDir = derivedMediaDirByContentKind[content.kind];
    return mediaDir !== undefined &&
      rel.startsWith(mediaDir) &&
      !isRuntimeOverlayPath(rel.slice(mediaDir.length));
  }
  return content.kind === "RPG_MAKER_PROJECT" && content.engine === "RPGMV" &&
    rpgPluginScenarioPath(content.entryFile, logicalKey) !== null;
}

function gameResource(kind: ResourceKind, config: RuntimeConfiguration, files: readonly RuntimeContentFile[],
  pspProject = false, overlayRoot?: string): ResourcePlan {
  const content = config.content, entry = "entryFile" in content ? content.entryFile : null;
  const plan: ResourcePlan = {role: "game", kind, ordinal: 0, files: []};
  if (entry) {plan.entryFile = entry;}
  if (content.kind === "DOS_BUNDLE") {return {...plan, files: [content.entryFile], paths: {[content.entryFile]: "game.zip"}};}
  const packed = kind === "SEEKABLE_BLOB" && (content.kind === "RPG_MAKER_PROJECT" || pspProject);
  if (["FILE_TREE", "NATIVE_WEB", "ISOLATED_WEB"].includes(kind) || packed) {
    const root = gameProjectRoot(content, files);
    const activeOverlay = overlayRoot !== undefined ? `${overlayRoot}/` : null;
    plan.files = files.filter(file => includeProjectFile(content, file.logicalKey, root, activeOverlay)).map(file => file.logicalKey);
    if (kind === "FILE_TREE" || packed) {
      plan.paths = projectPaths(plan.files, entry ?? "", root);
      if (entry) {plan.entryFile = plan.paths[entry];}
    }
    if (kind === "FILE_TREE" && content.kind === "CATSYSTEM2_PROJECT") {
      const selected = new Set(plan.files);
      plan.indexDigest = contentHash(files.filter(file => selected.has(file.logicalKey)).map(file => ({...file,
        logicalKey: plan.paths![file.logicalKey]})), "TREE");
    }
    if (packed) {plan.encoding = "ZIP";}
    return plan;
  }
  if (!entry) {configurationFailure("RUNTIME_ENTRY_MISSING");}
  return {...plan, files: [entry]};
}

function projectPaths(keys: readonly string[], entry: string, root = entry.slice(0, entry.lastIndexOf("/") + 1)): Record<string, string> {
  if (keys.some(key => !key.startsWith(root))) {configurationFailure("RUNTIME_PROJECT_PATH_INVALID");}
  return Object.fromEntries(keys.map(key => [key, key.slice(root.length)]));
}

/** A list uses the same identity rules without reading archives or preparing playable resources. */
export function inspectRuntimeIdentity(request: PrepareRuntimeRequest) {
  const {identity, declaration} = prepareIdentity(request);
  return {...identity, readFormats: declaration.checkpoint?.readFormats ?? []};
}

export function selectedRuntimeCore(request: Pick<PrepareRuntimeRequest, "directory" | "coreId">) {
  const directory = request.directory, selectedCore = request.coreId ?? directory.defaultCoreId;
  if (!identifier(directory.platformId) || !identifier(directory.defaultCoreId) || !identifier(selectedCore) ||
    !Array.isArray(directory.allowedCoreIds) || new Set(directory.allowedCoreIds).size !== directory.allowedCoreIds.length ||
    !directory.allowedCoreIds.every(identifier) || !directory.allowedCoreIds.includes(directory.defaultCoreId) ||
    !directory.allowedCoreIds.includes(selectedCore)) {configurationFailure("RUNTIME_CORE_UNAVAILABLE", {coreId: selectedCore});}
  return selectedCore;
}

export function validateConfiguredOptions(platformId: string, config: RuntimeConfiguration, files: readonly RuntimeContentFile[]) {
  for (const coreId of Object.keys(config.cores ?? {})) {
    const {target} = resolveRuntimeTarget(platformId, coreId, config.content);
    prepareTargetOptions(config, target, coreId, files);
  }
}
