import type {RPGEngine, RuntimeConfiguration, RuntimeContent, RuntimeContentFile} from "./types.js";
import {officialRtp, rgssEngine} from "./rpg-rtp.js";
import {configurationFailure, exact, identifier, isRuntimeOverlayPath, logicalPath, object} from "./validation.js";
import {rpgEntryFiles} from "./rpg-entry-files.js";
import {validateSoftpalFiles} from "./native-vn.js";
import {majiroProjectRoot, validateMajiroFiles} from "./majiro.js";
import {n2systemProjectRoot, validateN2SystemFiles} from "./n2system.js";
import {nexasProjectRoot, validateNexasFiles} from "./nexas.js";
import {qlieProjectRoot, validateQlieFiles} from "./qlie.js";
export {majiroProjectRoot, validateMajiroFiles, n2systemProjectRoot, validateN2SystemFiles, nexasProjectRoot, validateNexasFiles, qlieProjectRoot, validateQlieFiles};

const entryKinds = ["SINGLE_FILE", "ARCADE", "ONS_PROJECT", "KIRIKIRI_PROJECT", "BUTTERSCOTCH_PROJECT",
  "TYRANOSCRIPT_PROJECT", "NXENGINE_PROJECT", "DAPHNE_PROJECT", "BGI_PROJECT", "SIGLUS_PROJECT"];
const entrylessKinds = [
  "SOFTPAL_PROJECT",
  "SCUMMVM_PROJECT", "CATSYSTEM2_PROJECT", "ARTEMIS_PROJECT", "YURIS_PROJECT", "RENPY_PROJECT",
  "CMVS_PROJECT", "LIVEMAKER_PROJECT", "QLIE_PROJECT", "N2SYSTEM_PROJECT", "MAJIRO_PROJECT", "NEXAS_PROJECT", "SYSTEMNNN_PROJECT", "REALLIVE_PROJECT", "AVG32_PROJECT",
  "XSYSTEM4_PROJECT", "XSYSTEM35_PROJECT", "SYSTEM3_PROJECT", "FVP_PROJECT", "AI5WIN_PROJECT", "LOVE_PROJECT", "SHIINA_PROJECT", "WOLF_PROJECT",
];
const engines = ["RPG2000", "RPG2003", "RPGXP", "RPGVX", "RPGVXACE", "RPGMV", "RPGMZ"];

/** Accept only game-specific rules; declarations and installed BIOS are resolved at launch. */
export function parseRuntimeConfiguration(value: unknown): RuntimeConfiguration {
  if (!object(value) || !exact(value, ["content"], ["cores"])) {configurationFailure();}
  const content = parseContent(value.content);
  if (value.cores !== undefined) {
    if (!object(value.cores) || Object.keys(value.cores).length > 128) {configurationFailure();}
    for (const [coreId, core] of Object.entries(value.cores)) {
      if (!identifier(coreId) || !object(core) || !exact(core, [], ["parentFiles", "options", "romSet"])) {configurationFailure();}
      validateROMSet(core.romSet, content);
      if (core.options !== undefined && !object(core.options)) {configurationFailure();}
      if (core.parentFiles !== undefined && (!["ARCADE", "SINGLE_FILE"].includes(content.kind) || !Array.isArray(core.parentFiles) ||
        core.parentFiles.length > 32 || !core.parentFiles.every(path => logicalPath(path)) ||
        new Set(core.parentFiles).size !== core.parentFiles.length)) {configurationFailure();}
    }
  }
  // The returned object cannot be mutated by the caller after an async launch starts.
  return structuredClone(value) as RuntimeConfiguration;
}

function validateROMSet(value: unknown, content: RuntimeContent) {
  if (value !== undefined && (content.kind !== "ARCADE" || typeof value !== "string" ||
    !/^[a-z0-9_]{1,128}$/u.test(value))) {configurationFailure("RUNTIME_ROM_SET_INVALID");}
}

/** A recorded RTP is only ever the official package of the project's own RGSS engine. */
function validateRpgContent(value: Record<string, unknown>): void {
  if (!exact(value, ["kind", "entryFile", "engine"], ["rtp"]) || !logicalPath(value.entryFile) || !engines.includes(String(value.engine))) {configurationFailure();}
  const engine = value.engine as RPGEngine;
  if (value.rtp !== undefined && (!rgssEngine(engine) || value.rtp !== officialRtp[engine])) {configurationFailure();}
}

function parseContent(value: unknown): RuntimeContent {
  if (!object(value) || typeof value.kind !== "string") {configurationFailure();}
  if (entrylessKinds.includes(value.kind)) {
    if (!exact(value, ["kind"])) {configurationFailure();}
  } else if (value.kind === "DOS_BUNDLE") {
    if (!exact(value, ["kind", "entryFile"], ["entryPath"]) || !logicalPath(value.entryFile) ||
      value.entryPath !== undefined && !logicalPath(value.entryPath)) {configurationFailure();}
  } else if (value.kind === "RPG_MAKER_PROJECT") {
    validateRpgContent(value);
  } else if (!entryKinds.includes(value.kind) || !exact(value, ["kind", "entryFile"]) || !logicalPath(value.entryFile)) {configurationFailure();}
  return value as RuntimeContent;
}

const projectFileValidators: Readonly<Partial<Record<RuntimeContent["kind"], (files: readonly RuntimeContentFile[]) => void>>> = {
  SOFTPAL_PROJECT: validateSoftpalFiles,
  CATSYSTEM2_PROJECT: validateCatSystem2Files,
  ARTEMIS_PROJECT: validateArtemisFiles,
  YURIS_PROJECT: validateYurisFiles,
  RENPY_PROJECT: validateRenpyFiles,
  CMVS_PROJECT: validateCmvsFiles,
  LIVEMAKER_PROJECT: validateLivemakerFiles,
  QLIE_PROJECT: validateQlieFiles,
  N2SYSTEM_PROJECT: validateN2SystemFiles,
  MAJIRO_PROJECT: validateMajiroFiles,
  NEXAS_PROJECT: validateNexasFiles,
  SYSTEMNNN_PROJECT: validateSystemNnnFiles,
  REALLIVE_PROJECT: validateRealLiveFiles,
  AVG32_PROJECT: validateAvg32Files,
  XSYSTEM4_PROJECT: validateXsystem4Files,
  XSYSTEM35_PROJECT: validateXsystem35Files,
  SYSTEM3_PROJECT: validateSystem3Files,
  FVP_PROJECT: validateFvpFiles,
  AI5WIN_PROJECT: validateAi5winFiles,
  LOVE_PROJECT: validateLoveFiles,
  SHIINA_PROJECT: validateShiinaFiles,
  WOLF_PROJECT: validateWolfFiles,
};

export function validateConfigurationFiles(config: RuntimeConfiguration, files: readonly RuntimeContentFile[]): void {
  projectFileValidators[config.content.kind]?.(files);
  const paths = new Set(files.map(file => file.logicalKey));
  if ("entryFile" in config.content && !paths.has(config.content.entryFile)) {
    configurationFailure("RUNTIME_ENTRY_MISSING", {logicalKey: config.content.entryFile});
  }
  if (config.content.kind === "RPG_MAKER_PROJECT" && !rpgEntryFiles(config.content.engine, files).includes(config.content.entryFile)) {
    configurationFailure("RUNTIME_RPG_ENTRY_INVALID", {logicalKey: config.content.entryFile});
  }
  for (const core of Object.values(config.cores ?? {})) {
    for (const path of core.parentFiles ?? []) {
      if (!paths.has(path)) {configurationFailure("RUNTIME_PARENT_MISSING", {logicalKey: path});}
    }
  }
}

export function validateCatSystem2Files(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  if (new Set(keys).size !== keys.length) {
    configurationFailure("RUNTIME_CATSYSTEM2_PROJECT_INVALID");
  }
  catSystem2ProjectRoot(files);
}

export function catSystem2ProjectRoot(files: readonly RuntimeContentFile[]): string {
  const roots = [...new Set(files.filter(file => !isRuntimeOverlayPath(file.logicalKey) &&
    file.sizeBytes > 0 && /\.exe$/iu.test(file.logicalKey))
    .map(file => file.logicalKey.slice(0, file.logicalKey.lastIndexOf("/") + 1)))];
  const depth = Math.min(...roots.map(root => root.split("/").length));
  const shallowest = roots.filter(root => root.split("/").length === depth);
  if (shallowest.length !== 1) {configurationFailure("RUNTIME_CATSYSTEM2_PROJECT_INVALID");}
  return shallowest[0];
}

export function validateYurisFiles(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  const hasContent = files.some(file =>
    file.sizeBytes > 0 && (/\.ypf$/iu.test(file.logicalKey) || /(?:^|\/)ysbin\/ysc\.ybn$/iu.test(file.logicalKey)),
  );
  if (files.length === 0 || new Set(keys).size !== keys.length || !hasContent) {
    configurationFailure("RUNTIME_YURIS_PROJECT_INVALID");
  }
}

export function validateRenpyFiles(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  const hasGameContent = files.some(file =>
    file.sizeBytes > 0 && /^game\/.+\.(?:rpa|rpi|rpyc|rpy|rpymc|rpym)$/iu.test(file.logicalKey),
  );
  if (files.length === 0 || new Set(keys).size !== keys.length || !hasGameContent) {
    configurationFailure("RUNTIME_RENPY_PROJECT_INVALID");
  }
}

export function validateFvpFiles(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  const hasScript = files.some(file =>
    file.sizeBytes > 0 && /^[^/]+\.(?:hcb|bch)$/iu.test(file.logicalKey),
  );
  if (files.length === 0 || new Set(keys).size !== keys.length || !hasScript) {
    configurationFailure("RUNTIME_FVP_PROJECT_INVALID");
  }
}

export function validateArtemisFiles(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  const hasProjectData = files.some(file => file.sizeBytes > 0 && (/^[^/]+\.pfs$/iu.test(file.logicalKey) || file.logicalKey.toLowerCase() === "system.ini"));
  if (new Set(keys).size !== keys.length || !hasProjectData) {
    configurationFailure("RUNTIME_ARTEMIS_PROJECT_INVALID");
  }
}

export function validateCmvsFiles(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  const startScripts = files.filter(file =>
    file.sizeBytes > 0 && /^data\/pack\/start\.(?:ps3|ps2|pss)$/iu.test(file.logicalKey),
  );
  const hasScriptArchive = files.some(file =>
    file.sizeBytes > 0 && /^data\/pack\/script\.cpz$/iu.test(file.logicalKey),
  );
  if (files.length === 0 || new Set(keys).size !== keys.length || startScripts.length !== 1 || !hasScriptArchive) {
    configurationFailure("RUNTIME_CMVS_PROJECT_INVALID");
  }
}

export function validateSystemNnnFiles(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  const hasEntryScript = files.some(file => file.sizeBytes > 0 && /(?:^|\/)spt\/sys\.spt$/iu.test(file.logicalKey));
  const hasProjectData = files.some(file =>
    file.sizeBytes > 0 && /(?:^|\/)(?:init2?\/[^/]+\.(?:xtx|fxf|cfg)|dwq\/[^/]+\.(?:gpk|dwq))$/iu.test(file.logicalKey),
  );
  if (files.length === 0 || new Set(keys).size !== keys.length || !hasEntryScript || !hasProjectData) {
    configurationFailure("RUNTIME_SYSTEMNNN_PROJECT_INVALID");
  }
}

function hasRootGameIni(files: readonly RuntimeContentFile[]): boolean {
  return files.some(file => {
    const lower = file.logicalKey.toLowerCase();
    return file.sizeBytes > 0 && /^[^/]+\.ini$/u.test(lower) && lower !== "setup.ini" && lower !== "save.ini";
  });
}

export function validateRealLiveFiles(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  const hasScenario = files.some(file =>
    file.sizeBytes > 0 && /(?:^|\/)seen(?:\d{4})?\.(?:txt|chs)$/iu.test(file.logicalKey),
  );
  if (files.length === 0 || new Set(keys).size !== keys.length || !hasRootGameIni(files) || !hasScenario) {
    configurationFailure("RUNTIME_REALLIVE_PROJECT_INVALID");
  }
}

export function validateAvg32Files(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  const hasScenario = files.some(file =>
    file.sizeBytes > 0 && /(?:^|\/)seen(?:\d{3})?\.txt$/iu.test(file.logicalKey),
  );
  if (files.length === 0 || new Set(keys).size !== keys.length || !hasRootGameIni(files) || !hasScenario) {
    configurationFailure("RUNTIME_AVG32_PROJECT_INVALID");
  }
}

function validateProjectFiles(
  files: readonly RuntimeContentFile[],
  hasRequiredContent: (file: RuntimeContentFile) => boolean,
  code: string,
): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  if (files.length === 0 || new Set(keys).size !== keys.length || !files.some(file => file.sizeBytes > 0 && hasRequiredContent(file))) {
    configurationFailure(code);
  }
}

export function validateXsystem4Files(files: readonly RuntimeContentFile[]): void {
  validateProjectFiles(
    files,
    file => /(?:^|\/)(?:system40|alicestart)\.ini$/iu.test(file.logicalKey) || /\.ain$/iu.test(file.logicalKey),
    "RUNTIME_XSYSTEM4_PROJECT_INVALID",
  );
}

export function validateXsystem35Files(files: readonly RuntimeContentFile[]): void {
  validateProjectFiles(
    files,
    file => /(?:^|\/)(?:[^/]+sa\.ald|adisk\.ald|xsystem35\.gr|system39\.ain|system39\.ini)$/iu.test(file.logicalKey),
    "RUNTIME_XSYSTEM35_PROJECT_INVALID",
  );
}

export function validateSystem3Files(files: readonly RuntimeContentFile[]): void {
  validateProjectFiles(
    files,
    file => /(?:^|\/)(?:adisk\.dat|diska\.dat|gdisk\.dat|agame\.dat|adisk\.pat|system3\.ini)$/iu.test(file.logicalKey),
    "RUNTIME_SYSTEM3_PROJECT_INVALID",
  );
}

export function validateAi5winFiles(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  const hasIni = files.some(file => file.sizeBytes > 0 && /(?:^|\/)[^/]+\.ini$/iu.test(file.logicalKey));
  const hasData = files.some(file => file.sizeBytes > 0 && /\.(?:arc|mes)$/iu.test(file.logicalKey));
  if (files.length === 0 || new Set(keys).size !== keys.length || !hasIni || !hasData) {
    configurationFailure("RUNTIME_AI5WIN_PROJECT_INVALID");
  }
}

export function validateLoveFiles(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  const hasRootMain = files.some(file => file.sizeBytes > 0 && file.logicalKey.toLowerCase() === "main.lua");
  const rootLoveArchives = files.filter(file => /^[^/]+\.love$/iu.test(file.logicalKey));
  const hasSingleRootLove = rootLoveArchives.length === 1 && rootLoveArchives[0].sizeBytes > 0;
  if (files.length === 0 || new Set(keys).size !== keys.length || (!hasRootMain && !hasSingleRootLove)) {
    configurationFailure("RUNTIME_LOVE_PROJECT_INVALID");
  }
}

export function shiinaProjectRoot(files: readonly RuntimeContentFile[]): string {
  const rioDirs = [...new Set(files
    .filter(file => !isRuntimeOverlayPath(file.logicalKey) && file.sizeBytes > 0 && /(?:^|\/)rio\.ini$/iu.test(file.logicalKey))
    .map(file => file.logicalKey.slice(0, file.logicalKey.lastIndexOf("/") + 1)))];
  return uniqueShallowestRoot(rioDirs, "RUNTIME_SHIINA_PROJECT_INVALID");
}

export function validateShiinaFiles(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  if (files.length === 0 || new Set(keys).size !== keys.length) {
    configurationFailure("RUNTIME_SHIINA_PROJECT_INVALID");
  }
  const root = shiinaProjectRoot(files);
  const hasWarArchive = files.some(file => !isRuntimeOverlayPath(file.logicalKey) &&
    file.logicalKey.startsWith(root) && file.sizeBytes > 0 && /\.war$/iu.test(file.logicalKey));
  if (!hasWarArchive) {
    configurationFailure("RUNTIME_SHIINA_PROJECT_INVALID");
  }
}

const wolfLooseSiblingPattern = /^(?:(?:data\/)?mapdata\/.+|(?:data\/)?basicdata\/(?:sysdatabase|database|cdatabase|commonevent|tilesetdata)\.dat|data\/[^/]+\.wolf|(?:game|gamepro)\.exe)$/iu;

function hasWolfLooseSupport(files: readonly RuntimeContentFile[], root: string): boolean {
  return files.some(file => {
    if (isRuntimeOverlayPath(file.logicalKey) || file.sizeBytes <= 0 || !file.logicalKey.startsWith(root)) {return false;}
    return wolfLooseSiblingPattern.test(file.logicalKey.slice(root.length));
  });
}

function uniqueShallowestRoot(roots: readonly string[], failureCode: string): string {
  if (roots.includes("")) {return "";}
  if (roots.length === 1) {return roots[0];}
  if (roots.length > 1) {
    const minDepth = Math.min(...roots.map(dir => dir.split("/").length));
    const shallowest = roots.filter(dir => dir.split("/").length === minDepth);
    if (shallowest.length === 1) {return shallowest[0];}
  }
  configurationFailure(failureCode);
}

export function wolfProjectRoot(files: readonly RuntimeContentFile[]): string {
  const candidates = new Set<string>();
  for (const file of files) {
    if (isRuntimeOverlayPath(file.logicalKey) || file.sizeBytes <= 0) {continue;}
    const key = file.logicalKey;
    const single = /^(.*\/)?data\.wolf$/iu.exec(key);
    if (single) {candidates.add(single[1] ?? ""); continue;}
    const split = /^(.*\/)?data\/basicdata\.wolf$/iu.exec(key);
    if (split) {candidates.add(split[1] ?? ""); continue;}
    const looseData = /^(.*\/)?data\/basicdata\/game\.dat$/iu.exec(key);
    if (looseData) {
      const root = looseData[1] ?? "";
      if (hasWolfLooseSupport(files, root)) {candidates.add(root);}
      continue;
    }
    const looseDirect = /^(.*\/)?basicdata\/game\.dat$/iu.exec(key);
    if (looseDirect) {
      const root = looseDirect[1] ?? "";
      if (!/(?:^|\/)data\/$/iu.test(root) && hasWolfLooseSupport(files, root)) {candidates.add(root);}
    }
  }
  return uniqueShallowestRoot([...candidates], "RUNTIME_WOLF_PROJECT_INVALID");
}

export function validateWolfFiles(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  if (files.length === 0 || new Set(keys).size !== keys.length) {
    configurationFailure("RUNTIME_WOLF_PROJECT_INVALID");
  }
  wolfProjectRoot(files);
}

const livemakerMarkerPattern = /(?:^|\/)(?:live\.dll|[^/]+\.(?:exe|dat|ext|lsb|lpm|lpb))$/iu;

export function livemakerProjectRoot(files: readonly RuntimeContentFile[]): string {
  const roots = [...new Set(files
    .filter(file => !isRuntimeOverlayPath(file.logicalKey) && file.sizeBytes > 0 && livemakerMarkerPattern.test(file.logicalKey))
    .map(file => file.logicalKey.slice(0, file.logicalKey.lastIndexOf("/") + 1)))];
  if (roots.includes("")) {return "";}
  if (roots.length === 1) {return roots[0];}
  if (roots.length > 1) {
    const minDepth = Math.min(...roots.map(dir => dir.split("/").length));
    const shallowest = roots.filter(dir => dir.split("/").length === minDepth);
    if (shallowest.length === 1) {return shallowest[0];}
  }
  return "";
}

export function validateLivemakerFiles(files: readonly RuntimeContentFile[]): void {
  const keys = files.map(file => file.logicalKey.toLowerCase());
  const hasContent = files.some(file =>
    !isRuntimeOverlayPath(file.logicalKey) && file.sizeBytes > 0 && livemakerMarkerPattern.test(file.logicalKey),
  );
  if (files.length === 0 || new Set(keys).size !== keys.length || !hasContent) {
    configurationFailure("RUNTIME_LIVEMAKER_PROJECT_INVALID");
  }
}
