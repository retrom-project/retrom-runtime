import type {RPGEngine, RuntimeConfiguration, RuntimeContent, RuntimeContentFile} from "./types.js";
import {officialRtp, rgssEngine} from "./rpg-rtp.js";
import {configurationFailure, exact, identifier, logicalPath, object} from "./validation.js";
import {rpgEntryFiles} from "./rpg-entry-files.js";

const entryKinds = ["SINGLE_FILE", "ARCADE", "ONS_PROJECT", "KIRIKIRI_PROJECT", "BUTTERSCOTCH_PROJECT",
  "TYRANOSCRIPT_PROJECT", "NXENGINE_PROJECT", "DAPHNE_PROJECT", "BGI_PROJECT", "SIGLUS_PROJECT"];
const entrylessKinds = ["SCUMMVM_PROJECT", "CATSYSTEM2_PROJECT", "ARTEMIS_PROJECT", "YURIS_PROJECT", "RENPY_PROJECT", "CMVS_PROJECT", "SYSTEMNNN_PROJECT", "REALLIVE_PROJECT", "AVG32_PROJECT"];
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

export function validateConfigurationFiles(config: RuntimeConfiguration, files: readonly RuntimeContentFile[]): void {
  if (config.content.kind === "CATSYSTEM2_PROJECT") {validateCatSystem2Files(files);}
  if (config.content.kind === "ARTEMIS_PROJECT") {validateArtemisFiles(files);}
  if (config.content.kind === "YURIS_PROJECT") {validateYurisFiles(files);}
  if (config.content.kind === "RENPY_PROJECT") {validateRenpyFiles(files);}
  if (config.content.kind === "CMVS_PROJECT") {validateCmvsFiles(files);}
  if (config.content.kind === "SYSTEMNNN_PROJECT") {validateSystemNnnFiles(files);}
  if (config.content.kind === "REALLIVE_PROJECT") {validateRealLiveFiles(files);}
  if (config.content.kind === "AVG32_PROJECT") {validateAvg32Files(files);}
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
  if (new Set(keys).size !== keys.length || !files.some(file => file.sizeBytes > 0 && /\.exe$/iu.test(file.logicalKey))) {
    configurationFailure("RUNTIME_CATSYSTEM2_PROJECT_INVALID");
  }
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
