import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const openshiinaSaveFormat = "openshiina-save-files-v1";
export const openshiinaSaveMaximum = 128 * 1024 * 1024;
export type OpenShiinaSnapshot = FileSaveSnapshot & {format: "openshiina-save-files"};

const invalid = "OPENSHIINA_CHECKPOINT_INVALID";

const codec = fileSaveCodec({
  format: "openshiina-save-files",
  maximum: openshiinaSaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  deletions: false,
  invalid,
  noSave: "OPENSHIINA_NO_SAVE",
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

export function encodeOpenShiinaSave(snapshot: OpenShiinaSnapshot, identity: string): Uint8Array {
  if (snapshot && Array.isArray(snapshot.files)) {validateNamespaces(snapshot);}
  return codec.encode(snapshot, identity);
}

export function decodeOpenShiinaSave(bytes: Uint8Array, identity: string): OpenShiinaSnapshot {
  const decoded = codec.decode(bytes, identity) as OpenShiinaSnapshot;
  validateNamespaces(decoded);
  return decoded;
}
