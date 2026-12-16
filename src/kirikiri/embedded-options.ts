import {
  MAXIMUM_KIRIKIRI_METADATA_FILES,
  peView,
  readBoundedFileRange,
  readKirikiriPeMetadata,
  walkKirikiriPeResources,
  type KirikiriMetadataFile,
} from "./pe-metadata.js";

type DebugWinValue = "no" | "yes";

const MAXIMUM_OPTION_BYTES = 64 * 1024;
const KIRIKIRI_Z_OPTION_RESOURCE_ID = 139;
const XOPT_MAGIC = new TextEncoder().encode("XOPT_EMBED_AREA_");
const utf8Decoder = new TextDecoder("utf-8");
const utf16LeDecoder = new TextDecoder("utf-16le");
const utf16BeDecoder = new TextDecoder("utf-16be");

function decodeOptionText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return utf16LeDecoder.decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return utf16BeDecoder.decode(bytes.subarray(2));
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return utf8Decoder.decode(bytes.subarray(3));
  }
  return utf8Decoder.decode(bytes);
}

function unescapeKirikiriValue(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch !== "\\" || i + 1 >= raw.length) {
      out += ch;
      continue;
    }
    const next = raw[++i]!;
    if (next === "x" || next === "X") {
      const hex = /^[0-9a-fA-F]{1,4}/u.exec(raw.slice(i + 1));
      if (!hex) {return "";}
      out += String.fromCharCode(Number.parseInt(hex[0], 16));
      i += hex[0].length;
    } else if (next === "n") {out += "\n";}
    else if (next === "r") {out += "\r";}
    else if (next === "t") {out += "\t";}
    else {out += next;}
  }
  return out;
}

function parseOptionValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0]!;
    let inner = "";
    let closed = false;
    for (let i = 1; i < trimmed.length; i++) {
      const ch = trimmed[i]!;
      if (ch === "\\" && i + 1 < trimmed.length) {
        inner += ch + trimmed[++i]!;
      } else if (ch === quote) {
        closed = true;
        break;
      } else {
        inner += ch;
      }
    }
    return closed ? unescapeKirikiriValue(inner) : null;
  }
  return unescapeKirikiriValue(trimmed);
}

// Parse KiriKiri2/Z option text (used by .cf files, Z TEXT/#139 resources, and
// KiriKiri2 XOPT_EMBED_AREA_ blocks) for the standard `debugwin` flag only.
// Other embedded options such as `steam`, `datapath`, or Win32 allocator flags
// remain owned by explicit runtime options and platform contracts.
export function parseKirikiriDebugWinOption(bytes: Uint8Array): DebugWinValue | null {
  const text = decodeOptionText(bytes);
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";")) {continue;}
    const eq = line.indexOf("=");
    const key = (eq === -1 ? line : line.slice(0, eq)).trim();
    if (key !== "debugwin") {continue;}
    const decoded = eq === -1 ? "yes" : parseOptionValue(line.slice(eq + 1));
    return decoded === "no" || decoded === "yes" ? decoded : null;
  }
  return null;
}

function hasMagicAtStart(bytes: Uint8Array, magic: Uint8Array): boolean {
  if (bytes.length < magic.length) {return false;}
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) {return false;}
  }
  return true;
}

async function readExecutableDebugWinOptions(
  file: KirikiriMetadataFile,
  signal?: AbortSignal,
): Promise<Set<DebugWinValue>> {
  const values = new Set<DebugWinValue>();
  const meta = await readKirikiriPeMetadata(file, signal);
  if (!meta) {return values;}
  if (meta.resourceBytes) {
    walkKirikiriPeResources(meta.resourceBytes, meta.resourceRva, {
      matchType: (_id, name) => name !== null && name.toUpperCase() === "TEXT",
      matchName: (id, name) => name === null && id === KIRIKIRI_Z_OPTION_RESOURCE_ID,
      maxLeafBytes: MAXIMUM_OPTION_BYTES,
      onLeaf: leaf => {
        const parsed = parseKirikiriDebugWinOption(leaf);
        if (parsed) {values.add(parsed);}
      },
    });
  }
  if (meta.imageEnd + 20 <= file.reader.sizeBytes) {
    const header = await meta.read(meta.imageEnd, 20);
    if (hasMagicAtStart(header, XOPT_MAGIC)) {
      const areaSize = peView(header).getUint32(16, true);
      if (areaSize > 0 && areaSize <= MAXIMUM_OPTION_BYTES) {
        const available = Math.min(areaSize, file.reader.sizeBytes - (meta.imageEnd + 20));
        if (available > 0) {
          const raw = await meta.read(meta.imageEnd + 20, available);
          const nul = raw.indexOf(0);
          const parsed = parseKirikiriDebugWinOption(nul === -1 ? raw : raw.subarray(0, nul));
          if (parsed) {values.add(parsed);}
        }
      }
    }
  }
  return values;
}

async function resolveConfigFileDebugWin(
  files: readonly KirikiriMetadataFile[],
  signal?: AbortSignal,
): Promise<{decided: boolean; value: DebugWinValue | null}> {
  const configs = files.filter(file => !file.path.includes("/") && /\.cf$/iu.test(file.path));
  if (!configs.length || configs.length > MAXIMUM_KIRIKIRI_METADATA_FILES) {return {decided: false, value: null};}
  const values = new Set<DebugWinValue>();
  try {
    for (const file of configs) {
      if (file.reader.sizeBytes <= 0 || file.reader.sizeBytes > MAXIMUM_OPTION_BYTES) {continue;}
      const bytes = await readBoundedFileRange(file, 0, file.reader.sizeBytes, signal);
      const parsed = parseKirikiriDebugWinOption(bytes);
      if (parsed) {values.add(parsed);}
    }
  } catch {
    signal?.throwIfAborted();
    return {decided: true, value: null};
  }
  if (values.size === 1) {return {decided: true, value: [...values][0]!};}
  if (values.size > 1) {return {decided: true, value: null};}
  return {decided: false, value: null};
}

export async function resolveKirikiriEmbeddedArguments(
  explicitArguments: readonly string[],
  files: readonly KirikiriMetadataFile[],
  signal?: AbortSignal,
): Promise<string[]> {
  signal?.throwIfAborted();
  if (explicitArguments.some(arg => arg.split("=", 1)[0]!.toLowerCase() === "-debugwin")) {return [];}
  const configResult = await resolveConfigFileDebugWin(files, signal);
  if (configResult.decided) {return configResult.value ? [`-debugwin=${configResult.value}`] : [];}
  const executables = files.filter(file => !file.path.includes("/") && /\.exe$/iu.test(file.path));
  if (!executables.length || executables.length > MAXIMUM_KIRIKIRI_METADATA_FILES) {return [];}
  const values = new Set<DebugWinValue>();
  try {
    for (const file of executables) {
      for (const found of await readExecutableDebugWinOptions(file, signal)) {values.add(found);}
    }
  } catch {
    signal?.throwIfAborted();
    return [];
  }
  return values.size === 1 ? [`-debugwin=${[...values][0]!}`] : [];
}
