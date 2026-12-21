import {partitionedFileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const openshiinaSaveFormat = "openshiina-save-files-v1";
export const openshiinaSaveMaximum = 128 * 1024 * 1024;
export type OpenShiinaSnapshot = FileSaveSnapshot & {format: "openshiina-save-files"};

const codec = partitionedFileSaveCodec<OpenShiinaSnapshot>({
  format: "openshiina-save-files",
  maximum: openshiinaSaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  invalid: "OPENSHIINA_CHECKPOINT_INVALID",
  noSave: "OPENSHIINA_NO_SAVE",
});

export const encodeOpenShiinaSave = codec.encode;
export const decodeOpenShiinaSave = codec.decode;
