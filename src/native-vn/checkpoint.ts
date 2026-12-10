import {fileSaveCodec} from "../provider/file-save-codec.js";

export const nativeVnCodecs = {
  softpal: fileSaveCodec({
    // Base64 can occupy at most three native bytes per four serialized bytes.
    // The full JSON bound below still includes the envelope and file metadata.
    format: "softpal-save-files", maximum: 128 * 1024 * 1024, decodedMaximum: 96 * 1024 * 1024,
    deletions: false, invalid: "SOFTPAL_CHECKPOINT_INVALID", noSave: "SOFTPAL_NO_SAVE",
    progress: (path, size) => /(?:^|\/)save\d+\.dat$/u.test(path) && size >= 512,
  }),
};
