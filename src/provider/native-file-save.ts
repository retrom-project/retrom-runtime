export type SaveFile = readonly [string, Uint8Array];

/** Preserve the native file envelope while each core owns file names and contents. */
export function nativeFileSaveCodec(options: {
  maximumBytes: number;
  maximumFiles: number;
  errorCode: string;
  validateFiles: (files: readonly SaveFile[]) => void;
  validateIdentity?: (identity: string) => boolean;
}) {
  const invalid = () => new Error(options.errorCode);
  const validIdentity = options.validateIdentity ?? ((identity: string) => /^[a-f0-9]{64}$/u.test(identity));
  const encodeSave = (identity: string, files: readonly SaveFile[]): Uint8Array => {
    options.validateFiles(files);
    if (!validIdentity(identity)) {throw invalid();}
    const entries = [...files].sort(([a], [b]) => a < b ? -1 : 1).map(([name, bytes]) => [name, toBase64(bytes)]);
    const bytes = new TextEncoder().encode(JSON.stringify({version: 1, identity, files: entries}));
    if (bytes.length > options.maximumBytes) {throw invalid();}
    return bytes;
  };
  const decodeSave = (bytes: Uint8Array, identity: string): SaveFile[] => {
    if (!bytes.length || bytes.length > options.maximumBytes || !validIdentity(identity)) {throw invalid();}
    try {
      const value = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes)) as {
        version: number; identity: string; files: [string, string][];
      };
      if (!value || Object.keys(value).sort().join(",") !== "files,identity,version" || value.version !== 1 ||
        value.identity !== identity || !Array.isArray(value.files) || value.files.length > options.maximumFiles) {throw invalid();}
      const files: SaveFile[] = value.files.map((entry) => {
        if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || typeof entry[1] !== "string") {throw invalid();}
        const data = Uint8Array.from(atob(entry[1]), (char) => char.charCodeAt(0));
        if (toBase64(data) !== entry[1]) {throw invalid();}
        return [entry[0], data];
      });
      options.validateFiles(files);
      return files;
    } catch {throw invalid();}
  };
  return {encodeSave, decodeSave};
}

function toBase64(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) {text += String.fromCharCode(...bytes.subarray(i, i + 8192));}
  return btoa(text);
}

/** Checks that a relative save path has safe, non-control slash-separated segments. */
export function isSafeRelativeSavePath(path: string, maxLength = 240): boolean {
  if (!path || path.length > maxLength || path.startsWith("/") || path.endsWith("/") || path.includes("\\") || path.includes("\0")) {
    return false;
  }
  return path.split("/").every((segment) => {
    if (!segment || segment === "." || segment === "..") {return false;}
    for (let i = 0; i < segment.length; i++) {
      if (segment.charCodeAt(i) < 0x20) {return false;}
    }
    return true;
  });
}

/** Builds a bounded save-file list validator shared across native file-backed save codecs. */
export function createSaveFileValidator(options: {
  maximumBytes: number;
  maximumFiles: number;
  errorCode: string;
  isSavePath: (path: string) => boolean;
}): (files: readonly SaveFile[]) => void {
  return (files: readonly SaveFile[]) => {
    if (files.length === 0 || files.length > options.maximumFiles) {throw new Error(options.errorCode);}
    const names = new Set<string>();
    let totalBytes = 0;
    for (const [name, data] of files) {
      if (!options.isSavePath(name) || names.has(name) || !(data instanceof Uint8Array)) {
        throw new Error(options.errorCode);
      }
      totalBytes += data.byteLength;
      if (totalBytes > options.maximumBytes) {throw new Error(options.errorCode);}
      names.add(name);
    }
  };
}
