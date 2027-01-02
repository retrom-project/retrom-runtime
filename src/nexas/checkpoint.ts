import {partitionedFileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const nexasSaveFormat = "nexas-save-files-v1";
export const nexasSaveMaximum = 128 * 1024 * 1024;
export type NexasSaveSnapshot = FileSaveSnapshot & {format: "nexas-save-files"};

const codec = partitionedFileSaveCodec<NexasSaveSnapshot>({
  format: "nexas-save-files",
  maximum: nexasSaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  invalid: "NEXAS_CHECKPOINT_INVALID",
  noSave: "NEXAS_NO_SAVE",
});

export const encodeNexasSave = codec.encode;
export const decodeNexasSave = codec.decode;
