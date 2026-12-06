import type {RuntimeContentFile} from "./types.js";
import {configurationFailure} from "./validation.js";
import {isRetromMetadataPath} from "../provider/project-index.js";

function projectKeys(files: readonly RuntimeContentFile[], code: string): string[] {
  files = files.filter(file => !isRetromMetadataPath(file.logicalKey));
  const keys = files.filter(file => file.sizeBytes > 0).map(file => file.logicalKey.toLowerCase());
  if (new Set(files.map(file => file.logicalKey.toLowerCase())).size !== files.length) {configurationFailure(code);}
  return keys;
}
export function validateSoftpalFiles(files: readonly RuntimeContentFile[]) {
  const code = "RUNTIME_SOFTPAL_PROJECT_INVALID", keys = projectKeys(files, code);
  if (!keys.includes("data.pac") && !(keys.includes("script.src") &&
    (keys.includes("archive.dat") || keys.includes("data/archive.dat")))) {configurationFailure(code);}
}
