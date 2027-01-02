import {parseRuntimeConfiguration, validateAi5winFiles, validateArtemisFiles, validateAvg32Files, validateCatSystem2Files, validateCmvsFiles, validateFvpFiles, validateLivemakerFiles, validateLoveFiles, validateMajiroFiles, validateN2SystemFiles, validateNexasFiles, validateQlieFiles, validateRealLiveFiles, validateRenpyFiles, validateShiinaFiles, validateSystem3Files, validateSystemNnnFiles, validateWolfFiles, validateXsystem35Files, validateXsystem4Files, validateYurisFiles} from "./configuration.js";
import {runtimeBindings, resolveRuntimeTarget} from "./catalog.js";
import {contentHash} from "./identity.js";
import type {RPGEngine, RuntimeConfiguration, RuntimeContent, RuntimeContentFile} from "./types.js";
import {configurationFailure, isRuntimeOverlayPath, logicalPath, object, utf8Compare} from "./validation.js";
import {validateConfiguredOptions} from "./prepare.js";
import {detectLcfEngine} from "./lcf.js";
import {declaredRtp} from "./rpg-rtp.js";
import {siglusLanguage} from "./siglus.js";
import {onsScriptEncoding, onsScriptSampleBytes} from "./ons-encoding.js";
import {symbianDefaultOptions} from "./symbian.js";
import formats from "./content-formats.json" with {type: "json"};
import type {FlycastMachine} from "./flycast-arcade.js";
import {playableArcadeMachine, type ArcadeCatalog} from "./arcade.js";
import {kirikiriEntry} from "./kirikiri-entry.js";
import {validateSoftpalFiles} from "./native-vn.js";
import {qliePackFooterBytes} from "./qlie.js";
import {defaultAi5winPatchOptions, defaultNativeVnPatchOptions, defaultBgiPatchOptions, defaultCatSystem2PatchOptions, defaultKirikiriPatchOptions, defaultLivemakerPatchOptions, defaultMajiroPatchOptions, defaultN2SystemPatchOptions, defaultNexasPatchOptions, defaultQliePatchOptions, defaultRealLivePatchOptions, defaultRpgMakerPatchOptions, defaultShiinaPatchOptions, defaultTyranoScriptPatchOptions, defaultWolfPatchOptions, defaultYurisPatchOptions} from "./kirikiri-patches.js";

export type ConfigureRequest = {
  platformId: string;
  coreIds: string[];
  files: RuntimeContentFile[];
  /** Bounded evidence is read by the host from these exact immutable files. */
  evidence?: Record<string, {text?: string; bytesBase64?: string; prefixBase64?: string; suffixBase64?: string}>;
  /** Archive members are inspected by the runtime; the outer archive remains the Game file. */
  archiveMembers?: Record<string, string[]>;
  arcadeCatalogs?: Readonly<Record<string, ArcadeCatalog>>;
  flycastCatalogs?: Readonly<Record<string, readonly FlycastMachine[]>>;
  selection?: {entryFile?: string; entryPath?: string; launch?: string; scummvm?: Record<string, string | null>};
};

/** Construct game-specific rules from immutable file facts, with no host storage IDs or installation state. */
export function configureRuntime(input: ConfigureRequest): RuntimeConfiguration {
  contentHash(input.files, "TREE");
  if (!Array.isArray(input.coreIds) || input.coreIds.length === 0 || !input.coreIds.every(core =>
    runtimeBindings.some(binding => binding.coreId === core && binding.platformIds.includes(input.platformId)))) {
    configurationFailure("RUNTIME_CORE_UNAVAILABLE");
  }
  validateEvidence(input);
  const content = constructContent(input);
  const cores = constructCores(input, content);
  const config = parseRuntimeConfiguration({content, ...(cores ? {cores} : {})});
  validateConfiguredOptions(input.platformId, config, input.files);
  return config;
}

const staticCoreDefaults: Readonly<Record<string, RuntimeConfiguration["cores"]>> = {
  softpal: {softpal: {options: {textEncoding: "sjis", language: "jp"}}},
  bgi: {ethornell: {options: {textEncoding: "auto"}}},
  yuris: {yuris: {options: {textEncoding: "auto"}}},
  renpy: {renpy_web: {options: {engineVersion: "auto"}}},
  cmvs: {cmvs: {options: {textEncoding: "auto", engineProfile: "auto"}}},
  livemaker: {livenyan: {options: {textEncoding: "auto"}}},
  qlie: {qlie: {options: {textEncoding: "auto"}}},
  n2system: {n2system: {options: {textEncoding: "auto"}}},
  majiro: {majiro: {options: {textEncoding: "auto"}}},
  nexas: {opennexas: {options: {textEncoding: "auto"}}},
  systemnnn: {systemnnn: {options: {textEncoding: "auto"}}},
  reallive: {siglus: {options: {nls: "auto"}}},
  avg32: {siglus: {options: {nls: "auto"}}},
  xsystem4: {xsystem4: {options: {textEncoding: "auto"}}},
  xsystem35: {xsystem35: {options: {textEncoding: "auto"}}},
  fvp: {rfvp: {options: {textEncoding: "auto"}}},
  ai5win: {ai5: {options: {textEncoding: "auto"}}},
  shiina: {openshiina: {options: {textEncoding: "auto"}}},
  love2d: {love: {options: {engineVersion: "auto"}}},
  wolf: {wolf_web: {options: {textEncoding: "auto"}}},
  mrp: {vmrp: {options: {memoryProfile: "standard"}}},
};

function constructCores(input: ConfigureRequest, content: RuntimeContent): RuntimeConfiguration["cores"] {
  if (input.platformId === "arcade" && content.kind === "ARCADE") {return arcadeParents(input, content.entryFile);}
  if (input.flycastCatalogs && "entryFile" in content) {return flycastParents(input, content.entryFile);}
  if (input.platformId === "scummvm") {return {scummvm: {options: scummvmOptions(input)}};}
  if (input.platformId === "ons" && "entryFile" in content) {
    return {onscripter_yuri: {options: {scriptEncoding: onsScriptEncoding(input.files, content.entryFile, input.evidence)}}};
  }
  if (input.platformId === "siglus" && "entryFile" in content) {
    return {siglus: {options: {language: siglusLanguage(input.files, content.entryFile)}}};
  }
  if (input.platformId === "symbian" && "entryFile" in content) {
    return {eka2l1: {options: symbianDefaultOptions(input.files, content.entryFile, input.evidence)}};
  }
  const patched = constructPatchCores(input, content);
  return patched !== null ? patched : staticCoreDefaults[input.platformId];
}

type PatchCoreOptionsBuilder = (request: ConfigureRequest & {launch?: string}) => NonNullable<RuntimeConfiguration["cores"]>[string]["options"] | undefined;

const simplePatchCoreSpecs: Readonly<Partial<Record<RuntimeContent["kind"], readonly [string, PatchCoreOptionsBuilder]>>> = {
  SOFTPAL_PROJECT: ["softpal", request => ({...defaultNativeVnPatchOptions(request), language: "jp"})],
  SHIINA_PROJECT: ["openshiina", defaultShiinaPatchOptions],
  WOLF_PROJECT: ["wolf_web", defaultWolfPatchOptions],
  LIVEMAKER_PROJECT: ["livenyan", defaultLivemakerPatchOptions],
  QLIE_PROJECT: ["qlie", defaultQliePatchOptions],
  N2SYSTEM_PROJECT: ["n2system", defaultN2SystemPatchOptions],
  MAJIRO_PROJECT: ["majiro", defaultMajiroPatchOptions],
  NEXAS_PROJECT: ["opennexas", defaultNexasPatchOptions],
  AI5WIN_PROJECT: ["ai5", defaultAi5winPatchOptions],
  YURIS_PROJECT: ["yuris", defaultYurisPatchOptions],
  REALLIVE_PROJECT: ["siglus", defaultRealLivePatchOptions],
  CATSYSTEM2_PROJECT: ["catsystem2_web", defaultCatSystem2PatchOptions],
};

function constructPatchCores(input: ConfigureRequest, content: RuntimeContent): RuntimeConfiguration["cores"] | null {
  const launch = validateLaunchSelection(input.selection?.launch);
  const request = launch === undefined ? input : {...input, launch};
  const spec = simplePatchCoreSpecs[content.kind];
  if (spec) {
    const [coreId, buildOptions] = spec;
    const options = buildOptions(request);
    return options ? {[coreId]: {options}} : undefined;
  }
  switch (content.kind) {
  case "KIRIKIRI_PROJECT": return kirikiriPatchCore(request, content.entryFile);
  case "TYRANOSCRIPT_PROJECT": return tyranoScriptPatchCore(request, content.entryFile);
  case "RPG_MAKER_PROJECT": return rpgMakerPatchCore(request, content.entryFile, content.engine);
  case "BGI_PROJECT": return {ethornell: {options: defaultBgiPatchOptions({...request, entryFile: content.entryFile})}};
  default: return null;
  }
}

function validateLaunchSelection(launch: unknown): string | undefined {
  if (launch === undefined) {return undefined;}
  if (typeof launch !== "string" || !launch.length || launch.length > 256) {configurationFailure("RUNTIME_CONFIGURATION_INVALID");}
  return launch;
}

function kirikiriPatchCore(input: ConfigureRequest & {launch?: string}, entryFile: string): RuntimeConfiguration["cores"] {
  const options = defaultKirikiriPatchOptions({...input, entryFile});
  return options ? {kirikiri2: {options}} : undefined;
}

function tyranoScriptPatchCore(input: ConfigureRequest & {launch?: string}, entryFile: string): RuntimeConfiguration["cores"] {
  const options = defaultTyranoScriptPatchOptions({...input, entryFile});
  return options ? {tyranoscript: {options}} : undefined;
}

function rpgMakerPatchCore(input: ConfigureRequest & {launch?: string}, entryFile: string, engine: RPGEngine): RuntimeConfiguration["cores"] {
  const options = defaultRpgMakerPatchOptions({...input, entryFile, engine});
  return options ? {rpgmaker: {options}} : undefined;
}

const entrylessProjects: Readonly<Record<string, {kind: Exclude<RuntimeContent, {entryFile: string}>["kind"]; validate?: (files: readonly RuntimeContentFile[], evidence?: ConfigureRequest["evidence"]) => void}>> = {
  softpal: {kind: "SOFTPAL_PROJECT", validate: validateSoftpalFiles},
  scummvm: {kind: "SCUMMVM_PROJECT"},
  catsystem2: {kind: "CATSYSTEM2_PROJECT", validate: validateCatSystem2Files},
  artemis: {kind: "ARTEMIS_PROJECT", validate: validateArtemisFiles},
  yuris: {kind: "YURIS_PROJECT", validate: validateYurisFiles},
  renpy: {kind: "RENPY_PROJECT", validate: validateRenpyFiles},
  cmvs: {kind: "CMVS_PROJECT", validate: validateCmvsFiles},
  livemaker: {kind: "LIVEMAKER_PROJECT", validate: validateLivemakerFiles},
  qlie: {kind: "QLIE_PROJECT", validate: validateQlieFiles},
  n2system: {kind: "N2SYSTEM_PROJECT", validate: validateN2SystemFiles},
  majiro: {kind: "MAJIRO_PROJECT", validate: validateMajiroFiles},
  nexas: {kind: "NEXAS_PROJECT", validate: validateNexasFiles},
  systemnnn: {kind: "SYSTEMNNN_PROJECT", validate: validateSystemNnnFiles},
  reallive: {kind: "REALLIVE_PROJECT", validate: validateRealLiveFiles},
  avg32: {kind: "AVG32_PROJECT", validate: validateAvg32Files},
  xsystem4: {kind: "XSYSTEM4_PROJECT", validate: validateXsystem4Files},
  xsystem35: {kind: "XSYSTEM35_PROJECT", validate: validateXsystem35Files},
  system3: {kind: "SYSTEM3_PROJECT", validate: validateSystem3Files},
  fvp: {kind: "FVP_PROJECT", validate: validateFvpFiles},
  ai5win: {kind: "AI5WIN_PROJECT", validate: validateAi5winFiles},
  love2d: {kind: "LOVE_PROJECT", validate: validateLoveFiles},
  shiina: {kind: "SHIINA_PROJECT", validate: validateShiinaFiles},
  wolf: {kind: "WOLF_PROJECT", validate: validateWolfFiles},
};

function constructContent(input: ConfigureRequest): RuntimeContent {
  const entryless = entrylessProjects[input.platformId];
  if (entryless) {
    entryless.validate?.(input.files, input.evidence);
    return {kind: entryless.kind};
  }
  const choose = (test: (name: string) => boolean) => chooseFile(input, test);
  switch (input.platformId) {
  case "rpgmaker": return rpgContent(input);
  case "dos": return dosContent(input);
  case "arcade": return {kind: "ARCADE", entryFile: arcadeEntry(input).logicalKey};
  case "ons": return {kind: "ONS_PROJECT", entryFile: choosePreferred(input, [/(?:^|\/)nscript\.dat$/u, /(?:^|\/)nscr_sec\.dat$/u, /(?:^|\/)0\.txt$/u, /(?:^|\/)00\.txt$/u]).logicalKey};
  case "kirikiri": return {kind: "KIRIKIRI_PROJECT", entryFile: kirikiriEntry(input)};
  case "butterscotch": return {kind: "BUTTERSCOTCH_PROJECT", entryFile: choosePreferred(input, [/(?:^|\/)data\.win$/u, /(?:^|\/)runner\.js$/u, /(?:^|\/)game\.js$/u, /(?:^|\/)data\.js$/u, /(?:^|\/)index\.html$/u]).logicalKey};
  case "tyranoscript": return {kind: "TYRANOSCRIPT_PROJECT", entryFile: tyranoScriptEntry(input).logicalKey};
  case "bgi": return {kind: "BGI_PROJECT", entryFile: choose(name => /(?:^|\/)system\.arc$/u.test(name)).logicalKey};
  case "siglus": return {kind: "SIGLUS_PROJECT", entryFile: choose(name => /(?:^|\/)scene\.pck$/u.test(name)).logicalKey};
  case "cavestory": return {kind: "NXENGINE_PROJECT", entryFile: choose(name => /(?:^|\/)doukutsu\.exe$/u.test(name)).logicalKey};
  case "daphne": return {kind: "DAPHNE_PROJECT", entryFile: choose(name => /\.(?:txt|framefile)$/u.test(name)).logicalKey};
  default: return singleFileContent(input);
  }
}

function dosContent(input: ConfigureRequest): RuntimeContent {
  const file = chooseFile(input, name => /\.(?:zip|dosz)$/u.test(name));
  const entries = input.archiveMembers?.[file.logicalKey] ?? [];
  if (input.selection?.entryPath !== undefined && !logicalPath(input.selection.entryPath)) {configurationFailure("RUNTIME_DOS_ENTRY_INVALID");}
  const possible = dosEntryCandidates(entries);
  const entryPath = input.selection?.entryPath ?? (possible.length === 1 ? possible[0] : null);
  if (entryPath !== null && !possible.includes(entryPath)) {configurationFailure("RUNTIME_DOS_ENTRY_INVALID");}
  return {kind: "DOS_BUNDLE", entryFile: file.logicalKey, ...(entryPath === null ? {} : {entryPath})};
}
/** Preserve complete safe paths; both configuration and the offline projection use these candidates. */
export function dosEntryCandidates(entries: readonly string[]) {
  return [...new Set(entries.filter(name => /\.(?:exe|com|bat)$/iu.test(name) && logicalPath(name)))].sort(utf8Compare);
}
function singleFileContent(input: ConfigureRequest): RuntimeContent {
  const declarations = formats.cores as Readonly<Record<string, {extensions: readonly string[]}>>;
  const resolved = input.coreIds.map(coreId => {
    const declaration = declarations[coreId];
    if (!declaration) {configurationFailure("RUNTIME_DECLARATION_INVALID");}
    const {target} = resolveRuntimeTarget(input.platformId, coreId, {kind: "SINGLE_FILE", entryFile: "content"});
    return {declaration, target};
  });
  const extensions = new Set(resolved.flatMap(({declaration, target}) =>
    target.inputs.some(item => item.role === "game-files")
      ? declaration.extensions
      : declaration.extensions.filter(ext => ext !== "cue" && ext !== "gdi")));
  if (resolved.some(({target}) => target.contentRequirements?.kind === "FLYCAST_CARTRIDGE")) {
    const parents = new Set(input.files.flatMap(file => Object.values(input.flycastCatalogs ?? {})
      .flatMap(catalog => catalog.filter(machine => machine.name === archiveName(file) && machine.parent).map(machine => machine.parent!))));
    return {kind: "SINGLE_FILE", entryFile: chooseFile(input, name => name.endsWith(".zip") &&
      !parents.has(name.split("/").at(-1)!.slice(0, -4))).logicalKey};
  }
  const sheets = ["cue", "gdi"].filter(ext => extensions.has(ext) &&
    input.files.some(file => file.name.toLowerCase().endsWith(`.${ext}`)));
  return {kind: "SINGLE_FILE", entryFile: chooseFile(input, name => sheets.length
    ? sheets.some(ext => name.endsWith(`.${ext}`))
    : extensions.has(name.slice(name.lastIndexOf(".") + 1))).logicalKey};
}
function flycastParents(input: ConfigureRequest, entryFile: string) {
  const entry = input.files.find(file => file.logicalKey === entryFile)!;
  return Object.fromEntries(input.coreIds.flatMap(coreId => {
    const catalog = input.flycastCatalogs?.[coreId];
    if (!catalog) {return [];}
    const parent = catalog.find(machine => machine.name === archiveName(entry))?.parent;
    const files = input.files.filter(file => parent && archiveName(file) === parent && /\.zip$/iu.test(file.name));
    return files.length ? [[coreId, {parentFiles: files.map(file => file.logicalKey)}]] : [];
  }));
}

function archiveName(file: RuntimeContentFile) {return file.name.split("/").at(-1)!.replace(/\.zip$/iu, "").toLowerCase();}
function arcadeAncestors(catalog: ArcadeCatalog | undefined, id: string): string[] {
  const parents: string[] = [], seen = new Set([id]);
  let machine = catalog?.[id];
  while (machine?.parent) {
    const parent = machine.parent;
    if (seen.has(parent) || seen.size > 32) {configurationFailure("RUNTIME_ARCADE_CATALOG_INVALID");}
    seen.add(parent); parents.push(parent); machine = catalog?.[parent];
  }
  return parents;
}
function arcadeEntry(input: ConfigureRequest): RuntimeContentFile {
  const candidates = input.files.filter(file => /\.zip$/iu.test(file.name) && !input.coreIds.some(core => {
    const machine = input.arcadeCatalogs?.[core]?.[archiveName(file)];
    return machine && !playableArcadeMachine(machine);
  }));
  if (input.selection?.entryFile) {return chooseFile({...input, files: candidates}, name => name.endsWith(".zip"));}
  const parents = new Set(input.coreIds.flatMap(core => candidates.flatMap(file =>
    arcadeAncestors(input.arcadeCatalogs?.[core], archiveName(file)))));
  const leaves = candidates.filter(file => !parents.has(archiveName(file)));
  if (leaves.length !== 1) {configurationFailure("RUNTIME_ENTRY_REQUIRED");}
  return leaves[0];
}
function arcadeParents(input: ConfigureRequest, entry: string): RuntimeConfiguration["cores"] {
  const file = input.files.find(file => file.logicalKey === entry)!;
  const cores: NonNullable<RuntimeConfiguration["cores"]> = {};
  for (const core of input.coreIds) {
    const catalog = input.arcadeCatalogs?.[core], parentFiles: string[] = [];
    for (const parent of arcadeAncestors(catalog, archiveName(file))) {
      if (catalog?.[parent]?.bios) {continue;}
      const matches = input.files.filter(item => /\.zip$/iu.test(item.name) && archiveName(item) === parent);
      if (matches.length > 1) {configurationFailure("RUNTIME_ENTRY_REQUIRED");}
      if (matches.length) {parentFiles.push(matches[0].logicalKey);}
    }
    if (parentFiles.length) {cores[core] = {parentFiles};}
  }
  return Object.keys(cores).length ? cores : undefined;
}
function chooseFile(input: ConfigureRequest, test: (name: string) => boolean): RuntimeContentFile {
  const candidates = input.files.filter(file => !isRuntimeOverlayPath(file.logicalKey) && test(file.name.toLowerCase()));
  if (input.selection?.entryFile) {
    const selected = candidates.find(file => file.logicalKey === input.selection!.entryFile);
    if (selected) {return selected;}
    configurationFailure("RUNTIME_ENTRY_MISSING");
  }
  if (candidates.length !== 1) {configurationFailure("RUNTIME_ENTRY_REQUIRED");}
  return candidates[0];
}
function rpgProjectEntries(
  file: RuntimeContentFile,
  engine: RPGEngine,
  files: readonly RuntimeContentFile[],
  filePaths: ReadonlySet<string>,
  evidenceText: string,
) {
  const root = file.logicalKey.replace(/js\/(?:rpg_core|rmmz_core)\.js$/iu, "");
  const entryNames = [file.logicalKey.replace(/js\/(?:rpg_core|rmmz_core)\.js$/iu, "index.html").toLowerCase()];
  if (engine === "RPGMZ" && filePaths.has(`${root.toLowerCase()}js/plugins/fossil.js`)) {
    entryNames.push(`${root.toLowerCase()}fossilindex.html`);
  }
  const rtp = declaredRtp(engine, evidenceText);
  return files.filter(entry => entryNames.includes(entry.logicalKey.toLowerCase()))
    .map(entry => ({kind: "RPG_MAKER_PROJECT" as const, entryFile: entry.logicalKey, engine, ...rtp ? {rtp} : {}}));
}
function defaultRpgProject(projects: readonly Extract<RuntimeContent, {kind: "RPG_MAKER_PROJECT"}>[]): RuntimeContent {
  const roots = new Set(projects.map(project => project.entryFile.slice(0, project.entryFile.lastIndexOf("/") + 1).toLowerCase()));
  const fossil = roots.size === 1
    ? projects.filter(project => project.engine === "RPGMZ" && project.entryFile.toLowerCase().endsWith("fossilindex.html"))
    : [];
  if (fossil.length === 1) {return fossil[0];}
  const defaults = projects.filter(project => projects.length === 1 ||
    project.entryFile.toLowerCase() === "index.html" && projects.every(candidate => candidate.engine === project.engine));
  if (defaults.length !== 1) {configurationFailure("RUNTIME_ENTRY_REQUIRED");}
  return defaults[0];
}
function detectRpgEngines(input: ConfigureRequest) {
  const engines = new Map<RuntimeContentFile, RPGEngine>();
  let sawGameIni = false;
  for (const file of input.files) {
    const name = file.logicalKey.toLowerCase();
    if (/(?:^|\/)js\/rmmz_core\.js$/u.test(name)) {engines.set(file, "RPGMZ");}
    else if (/(?:^|\/)js\/rpg_core\.js$/u.test(name)) {engines.set(file, "RPGMV");}
    else if (/(?:^|\/)game\.ini$/u.test(name)) {
      sawGameIni = true;
      const detected = tryRgssEngine(input.evidence?.[file.logicalKey]?.text ?? "");
      if (detected) {engines.set(file, detected);}
    } else if (/(?:^|\/)rpg_rt\.ldb$/u.test(name)) {
      const bytes = input.evidence?.[file.logicalKey]?.bytesBase64;
      if (!bytes) {configurationFailure("RUNTIME_RPG_EVIDENCE_REQUIRED");}
      engines.set(file, detectLcfEngine(Uint8Array.from(atob(bytes), character => character.charCodeAt(0))));
    }
  }
  return {engines, sawGameIni};
}

function rpgContent(input: ConfigureRequest): RuntimeContent {
  const {engines, sawGameIni} = detectRpgEngines(input);
  const filePaths = new Set(input.files.map(item => item.logicalKey.toLowerCase()));
  const projects = [...engines].flatMap(([file, engine]) =>
    rpgProjectEntries(file, engine, input.files, filePaths, input.evidence?.[file.logicalKey]?.text ?? ""));
  if (input.selection?.entryFile) {
    const selected = projects.filter(project => project.entryFile === input.selection!.entryFile);
    if (!selected.length) {configurationFailure("RUNTIME_RPG_ENTRY_INVALID");}
    if (selected.length !== 1) {configurationFailure("RUNTIME_RPG_ENGINE_AMBIGUOUS");}
    return selected[0];
  }
  if (!projects.length) {configurationFailure(sawGameIni ? "RUNTIME_RPG_EVIDENCE_REQUIRED" : "RUNTIME_RPG_ENGINE_AMBIGUOUS");}
  return defaultRpgProject(projects);
}
function scummvmOptions(input: ConfigureRequest) {
  const options = input.selection?.scummvm;
  if (!options || !object(options)) {configurationFailure("RUNTIME_SCUMMVM_SELECTION_REQUIRED");}
  return {...options};
}
function validOptionalBase64(value: unknown, maxLength: number): boolean {
  return value === undefined || (typeof value === "string" && value.length <= maxLength);
}
function validateEvidence(input: ConfigureRequest) {
  const maximumText = input.platformId === "tyranoscript" ? 8 * 1024 * 1024 : 262144;
  const maxPrefix = Math.ceil(onsScriptSampleBytes / 3) * 4;
  const maxSuffix = Math.ceil(qliePackFooterBytes / 3) * 4;
  for (const [path, evidence] of Object.entries(input.evidence ?? {})) {
    if (!input.files.some(file => file.logicalKey === path) || !object(evidence) ||
      !validOptionalBase64(evidence.text, maximumText) ||
      !validOptionalBase64(evidence.bytesBase64, 32 * 1024 * 1024) ||
      !validOptionalBase64(evidence.prefixBase64, maxPrefix) ||
      !validOptionalBase64(evidence.suffixBase64, maxSuffix)) {
      configurationFailure("RUNTIME_EVIDENCE_INVALID");
    }
  }
}

function tyranoScriptEntry(input: ConfigureRequest): RuntimeContentFile {
  const isNodeModule = (path: string) => path.split("/").some(part => part.toLowerCase() === "node_modules");
  const eligible = {...input, files: input.files.filter(file => !isNodeModule(file.logicalKey))};
  if (input.selection?.entryFile) {
    return chooseFile(eligible, name => /\.html$/u.test(name));
  }
  const byKey = new Map(eligible.files.filter(file => !isRuntimeOverlayPath(file.logicalKey)).map(file => [file.logicalKey, file]));
  const declared = new Map<string, RuntimeContentFile>();
  for (const file of eligible.files) {
    if (isRuntimeOverlayPath(file.logicalKey) || !/(?:^|\/)package\.json$/iu.test(file.logicalKey)) {continue;}
    const target = packageMainHtmlEntry(file.logicalKey, input.evidence?.[file.logicalKey]?.text, byKey);
    if (target) {declared.set(target.logicalKey, target);}
  }
  if (declared.size === 1) {return [...declared.values()][0];}
  return chooseFile(eligible, name => /(?:^|\/)index\.html$/u.test(name));
}

function packageMainHtmlEntry(
  packagePath: string,
  text: string | undefined,
  files: ReadonlyMap<string, RuntimeContentFile>,
): RuntimeContentFile | null {
  if (typeof text !== "string") {return null;}
  let parsed: unknown;
  try {parsed = JSON.parse(text);} catch {return null;}
  if (!object(parsed) || typeof parsed.main !== "string") {return null;}
  const normalized = parsed.main.trim().replace(/^app:\/\/\.\//iu, "").replace(/^\.\//u, "");
  if (!/\.html$/iu.test(normalized) || !logicalPath(normalized)) {return null;}
  const candidate = packagePath.slice(0, packagePath.lastIndexOf("/") + 1) + normalized;
  return files.get(candidate) ?? null;
}

function tryRgssEngine(text: string): RPGEngine | null {
  const scripts = /^scripts\s*=\s*[^\r\n]*\.(rxdata|rvdata2?)$/imu.exec(text)?.[1]?.toLowerCase();
  return scripts === "rxdata" ? "RPGXP" : scripts === "rvdata" ? "RPGVX" : scripts === "rvdata2" ? "RPGVXACE" : null;
}

function choosePreferred(input: ConfigureRequest, patterns: readonly RegExp[]): RuntimeContentFile {
  if (input.selection?.entryFile) {return chooseFile(input, () => true);}
  for (const pattern of patterns) {
    const matching = input.files.filter(file => pattern.test(file.name.toLowerCase()));
    if (matching.length === 1) {return matching[0];}
    if (matching.length > 1) {configurationFailure("RUNTIME_ENTRY_REQUIRED");}
  }
  configurationFailure("RUNTIME_ENTRY_MISSING");
}
