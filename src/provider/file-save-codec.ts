export type FileSaveSnapshot = {format: string; version: 1; scope: string; files: {path: string; data: string | null}[]};
type FileSavePolicy = {format: string; maximum: number; decodedMaximum: number; deletions?: boolean; invalid: string; noSave: string; progress(path: string, sizeBytes: number, data?: string): boolean};
export function fileSaveCodec(policy: FileSavePolicy) {
  const decode = (bytes: Uint8Array, identity: string): FileSaveSnapshot => {
    if (!bytes.byteLength || bytes.byteLength > policy.maximum) {invalid(policy);}
    let value: unknown;
    try {value = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));} catch {invalid(policy);}
    validate(value, identity, policy); return value;
  };
  const encode = (snapshot: FileSaveSnapshot, identity: string): Uint8Array => {
    validate(snapshot, identity, policy);
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
    if (bytes.byteLength > policy.maximum) {invalid(policy);} return bytes;
  };
  return {encode, decode};
}
export function partitionedFileSaveCodec<TSnapshot extends FileSaveSnapshot>(options: {
  format: TSnapshot["format"];
  maximum: number;
  decodedMaximum: number;
  invalid: string;
  noSave: string;
}) {
  const codec = fileSaveCodec({
    ...options,
    deletions: false,
    progress: (path, size) => path.startsWith("slots/") && size > 0,
  });
  const validateNamespaces = (snapshot: FileSaveSnapshot): void => {
    const relativePaths = new Set<string>();
    for (const entry of snapshot.files) {
      if (!entry || typeof entry.path !== "string") {throw new Error(options.invalid);}
      const slash = entry.path.indexOf("/");
      const namespace = slash > 0 ? entry.path.slice(0, slash) : "";
      const relative = slash > 0 ? entry.path.slice(slash + 1) : "";
      if ((namespace !== "slots" && namespace !== "global") || !relative || relativePaths.has(relative)) {
        throw new Error(options.invalid);
      }
      relativePaths.add(relative);
    }
  };
  return {
    encode(snapshot: TSnapshot, identity: string): Uint8Array {
      if (snapshot && Array.isArray(snapshot.files)) {validateNamespaces(snapshot);}
      return codec.encode(snapshot, identity);
    },
    decode(bytes: Uint8Array, identity: string): TSnapshot {
      const decoded = codec.decode(bytes, identity) as TSnapshot;
      validateNamespaces(decoded);
      return decoded;
    },
  };
}
function validate(value: unknown, identity: string, policy: FileSavePolicy): asserts value is FileSaveSnapshot {
  if (!record(value) || Object.keys(value).sort().join() !== "files,format,scope,version" ||
    value.format !== policy.format || value.version !== 1 || value.scope !== identity ||
    !Array.isArray(value.files) || value.files.length < 1 || value.files.length > 10000) {invalid(policy);}
  let previous = "", progress = false, decoded = 0;
  for (const entry of value.files) {
    if (!validEntry(entry) || entry.path <= previous || entry.data === null && policy.deletions === false) {invalid(policy);}
    previous = entry.path;
    if (typeof entry.data === "string") {
      const size = decodedSize(entry.data);
      decoded += size;
      if (decoded > policy.decodedMaximum) {invalid(policy);}
      if (policy.progress(entry.path, size, entry.data)) {progress = true;}
    }
  }
  if (!progress) {throw new Error(policy.noSave);}
}
function decodedSize(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return data.length / 4 * 3 - padding;
}
function validEntry(value: unknown): value is FileSaveSnapshot["files"][number] {
  return record(value) && Object.keys(value).sort().join() === "data,path" && validPath(value.path) &&
    (value.data === null || typeof value.data === "string" && isValidBase64(value.data));
}
function isValidBase64(data: string): boolean {
  const len = data.length;
  if ((len & 3) !== 0) {return false;}
  if (len === 0) {return true;}
  let end = len;
  if (data.charCodeAt(end - 1) === 61) {
    end--;
    if (data.charCodeAt(end - 1) === 61) {end--;}
  }
  for (let i = 0; i < end; i++) {
    const c = data.charCodeAt(i);
    if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47)) {
      return false;
    }
  }
  return true;
}
function validPath(path: unknown): path is string {
  return typeof path === "string" && path.length > 0 && path.length <= 4096 && !/[A-Z\\:]/u.test(path) &&
    ![...path].some(char => char.charCodeAt(0) < 32) && !path.startsWith("/") &&
    !path.split("/").some(part => !part || part === "." || part === "..");
}
function record(value: unknown): value is Record<string, unknown> {return value !== null && typeof value === "object" && !Array.isArray(value);}
function invalid(policy: FileSavePolicy): never {throw new Error(policy.invalid);}
