import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const livenyanSaveFormat = "livenyan-save-files-v1";
export const livenyanSaveMaximum = 128 * 1024 * 1024;
export type LivenyanSnapshot = FileSaveSnapshot & {format: "livenyan-save-files"};

const invalid = "LIVENYAN_CHECKPOINT_INVALID";

const codec = fileSaveCodec({
  format: "livenyan-save-files",
  maximum: livenyanSaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  deletions: false,
  invalid,
  noSave: "LIVENYAN_NO_SAVE",
  progress: (path, size) => path.startsWith("slots/") && size > 0,
});

function validateNamespaces(snapshot: FileSaveSnapshot): void {
  const relativePaths = new Set<string>();
  for (const entry of snapshot.files) {
    if (!entry || typeof entry.path !== "string") {throw new Error(invalid);}
    const slash = entry.path.indexOf("/");
    const namespace = slash > 0 ? entry.path.slice(0, slash) : "";
    const relative = slash > 0 ? entry.path.slice(slash + 1) : "";
    if ((namespace !== "slots" && namespace !== "global") || !relative || relativePaths.has(relative)) {
      throw new Error(invalid);
    }
    relativePaths.add(relative);
  }
}

export function encodeLivenyanSave(snapshot: LivenyanSnapshot, identity: string): Uint8Array {
  if (snapshot && Array.isArray(snapshot.files)) {validateNamespaces(snapshot);}
  return codec.encode(snapshot, identity);
}

export function decodeLivenyanSave(bytes: Uint8Array, identity: string): LivenyanSnapshot {
  const decoded = codec.decode(bytes, identity) as LivenyanSnapshot;
  validateNamespaces(decoded);
  return decoded;
}
