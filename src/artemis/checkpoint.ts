import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const artemisSaveFormat = "artemis-save-files-v1";
export const artemisSaveMaximum = 128 * 1024 * 1024;
export type ArtemisSnapshot = FileSaveSnapshot & {format: "artemis-save-files"};

const globalOnly = new Set(["saveg.dat", "system.dat", "aread.dat"]);
const thumbnailPattern = /\.(?:png|jpe?g|bmp|webp)$/u;

export function isArtemisProgressFile(path: string, sizeBytes: number): boolean {
  if (sizeBytes <= 0) {return false;}
  const base = path.split("/").at(-1) ?? "";
  return Boolean(base) && !globalOnly.has(base) && !thumbnailPattern.test(base);
}

const codec = fileSaveCodec({
  format: "artemis-save-files",
  maximum: artemisSaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  deletions: false,
  invalid: "ARTEMIS_CHECKPOINT_INVALID",
  noSave: "ARTEMIS_NO_SAVE",
  progress: isArtemisProgressFile,
});

export const encodeArtemisSave = codec.encode;
export const decodeArtemisSave = (bytes: Uint8Array, identity: string) =>
  codec.decode(bytes, identity) as ArtemisSnapshot;
