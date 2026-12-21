import {partitionedFileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const livenyanSaveFormat = "livenyan-save-files-v1";
export const livenyanSaveMaximum = 128 * 1024 * 1024;
export type LivenyanSnapshot = FileSaveSnapshot & {format: "livenyan-save-files"};

const codec = partitionedFileSaveCodec<LivenyanSnapshot>({
  format: "livenyan-save-files",
  maximum: livenyanSaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  invalid: "LIVENYAN_CHECKPOINT_INVALID",
  noSave: "LIVENYAN_NO_SAVE",
});

export const encodeLivenyanSave = codec.encode;
export const decodeLivenyanSave = codec.decode;
