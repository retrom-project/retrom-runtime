import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";
export const bgiSaveFormat = "bgi-save-files-v1";
export const bgiSaveMaximum = 128 * 1024 * 1024;
export type BgiSnapshot = FileSaveSnapshot & {format: "bgi-save-files"};
const settingsBasename = /^(?:bgi\.gdb|(?:config|system|sys|option|options|setting|settings|global)(?:\.[^/]+)?)$/u;
const progressBasename = /^(?:bgi\d{3,}\.cad|(?:quick|qsave|asave|auto|save)[^/]*\.(?:cad|sud|qsd|sav|dat)|[^/]*\d+\.(?:sud|sad|sah|bud|qsd|sav)|[^/]+\.(?:sad|sah|bud|qsd))$/u;
export function isBgiProgressSave(path: string, sizeBytes: number): boolean {
  if (sizeBytes <= 64) {return false;}
  const base = path.slice(path.lastIndexOf("/") + 1);
  return !settingsBasename.test(base) && progressBasename.test(base);
}
const codec = fileSaveCodec({format: "bgi-save-files", maximum: bgiSaveMaximum, decodedMaximum: 64 * 1024 * 1024, deletions: false,
  invalid: "BGI_CHECKPOINT_INVALID", noSave: "BGI_NO_SAVE", progress: isBgiProgressSave});
export const encodeBgiSave = codec.encode;
export const decodeBgiSave = (bytes: Uint8Array, identity: string) => codec.decode(bytes, identity) as BgiSnapshot;
