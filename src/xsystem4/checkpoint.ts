import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const xsystem4SaveFormat = "xsystem4-save-files-v1";
export const xsystem4SaveMaximum = 128 * 1024 * 1024;
export type Xsystem4Snapshot = FileSaveSnapshot & {format: "xsystem4-save-files"};

const nonProgressPattern = /(?:^|\/)(?:msgskip(?:flag)?\.(?:asd|sav)|key\d+\.dat|(?:[^/]*_)?sys(?:tem)?\.(?:asd|sav)|config\.(?:asd|sav|dat))$/u;
const saveExtensionPattern = /\.(?:rsm|asd|sav|json|dat|qnt|bmp|png)$/u;

const codec = fileSaveCodec({
  format: "xsystem4-save-files",
  maximum: xsystem4SaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  deletions: false,
  invalid: "XSYSTEM4_CHECKPOINT_INVALID",
  noSave: "XSYSTEM4_NO_SAVE",
  progress: (path, size) => size > 0 && !nonProgressPattern.test(path) && (saveExtensionPattern.test(path) || size > 16),
});

export const encodeXsystem4Save = codec.encode;
export const decodeXsystem4Save = (bytes: Uint8Array, identity: string) =>
  codec.decode(bytes, identity) as Xsystem4Snapshot;
