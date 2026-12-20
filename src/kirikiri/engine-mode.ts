import {
  decodeUtf16Le,
  MAXIMUM_KIRIKIRI_METADATA_FILES,
  peView,
  readBoundedFileRange,
  readKirikiriPeMetadata,
  requireKirikiriMetadataValid,
  walkKirikiriPeResources,
  type KirikiriMetadataFile,
} from "./pe-metadata.js";

export type KirikiriEngineMode = "AUTO" | "KIRIKIRI2" | "KIRIKIRI_Z";
type NativeMode = Exclude<KirikiriEngineMode, "AUTO">;
const align = (value: number) => Math.ceil(value / 4) * 4;

function collectResourceModes(meta: NonNullable<Awaited<ReturnType<typeof readKirikiriPeMetadata>>>, modes: Set<NativeMode>) {
  if (!meta.resourceBytes) {return;}
  walkKirikiriPeResources(meta.resourceBytes, meta.resourceRva, {
    matchType: (id, name) => name === null && id === 16, // RT_VERSION only.
    matchName: () => true,
    maxLeafBytes: 65535,
    onLeaf: leaf => {for (const mode of versionModes(leaf)) {modes.add(mode);}},
  });
}

// Read PE metadata as data through the same bounded Content I/O readers as the
// filesystem. Executables are never loaded, and names do not identify an engine.
async function executableModes(file: KirikiriMetadataFile, signal?: AbortSignal): Promise<Set<NativeMode>> {
  const modes = new Set<NativeMode>();
  const meta = await readKirikiriPeMetadata(file, signal);
  if (!meta) {return modes;}
  collectResourceModes(meta, modes);
  if (modes.size > 0 || meta.imageEnd + 64 > file.reader.sizeBytes) {return modes;}
  // Wrapper stubs (e.g. SoftDenchi SdW7) embed the KiriKiri PE at an aligned
  // overlay offset. Inspect bounded 4 KiB slices strictly as data.
  const scanEnd = Math.min(file.reader.sizeBytes - 64, meta.imageEnd + 256 * 1024);
  let attempts = 0;
  for (let base = meta.imageEnd; base <= scanEnd; base += 4096) {
    const chunkLen = Math.min(4096, file.reader.sizeBytes - base);
    if (chunkLen < 64) {break;}
    const chunk = await readBoundedFileRange(file, base, chunkLen, signal);
    const view = peView(chunk);
    for (let off = 0; off + 64 <= chunk.length && base + off <= scanEnd; off += 0x200) {
      if (chunk[off] !== 0x4d || chunk[off + 1] !== 0x5a) {continue;}
      const peAt = view.getUint32(off + 60, true);
      if (peAt < 64 || peAt > 1024 * 1024 || base + off + peAt + 24 > file.reader.sizeBytes) {continue;}
      if (++attempts > 4) {return modes;}
      try {
        const inner = await readKirikiriPeMetadata(file, signal, base + off);
        if (inner) {collectResourceModes(inner, modes);}
      } catch {
        signal?.throwIfAborted();
      }
      if (modes.size > 0) {return modes;}
    }
  }
  return modes;
}

// VERSIONINFO's typed, length-delimited tree prevents script strings or an
// unrelated PE section containing an engine name from becoming mode evidence.
function versionModes(bytes: Uint8Array): Set<NativeMode> {
  const data = peView(bytes), modes = new Set<NativeMode>(); let blocks = 0;
  function node(at: number, limit: number) {
    requireKirikiriMetadataValid(++blocks <= 4096 && at + 6 <= limit);
    const end = at + data.getUint16(at, true), units = data.getUint16(at + 2, true), type = data.getUint16(at + 4, true);
    requireKirikiriMetadataValid(end > at + 6 && end <= limit && type <= 1);
    let p = at + 6;
    while (p + 2 <= end && data.getUint16(p, true) !== 0) {p += 2;}
    requireKirikiriMetadataValid(p + 2 <= end);
    const key = decodeUtf16Le(bytes.subarray(at + 6, p)), start = align(p + 2), size = units * (type === 1 ? 2 : 1);
    requireKirikiriMetadataValid(start + size <= end);
    return {key, type, start, size, child: align(start + size), end};
  }
  type Node = ReturnType<typeof node>;
  function children(parent: Node) {
    const result: Node[] = [];
    for (let at = parent.child; at < parent.end;) {const child = node(at, parent.end); result.push(child); at = align(child.end);}
    return result;
  }
  const root = node(0, bytes.length);
  requireKirikiriMetadataValid(root.key === "VS_VERSION_INFO" && root.type === 0 && root.size === 52 && data.getUint32(root.start, true) === 0xfeef04bd);
  for (const info of children(root).filter(item => item.key === "StringFileInfo")) {
    requireKirikiriMetadataValid(info.size === 0);
    for (const table of children(info)) {
      requireKirikiriMetadataValid(/^[a-f\d]{8}$/iu.test(table.key) && table.size === 0);
      for (const item of children(table)) {
        if (item.key !== "ProductName" && item.key !== "FileDescription") {continue;}
        requireKirikiriMetadataValid(item.type === 1 && item.size >= 2 && data.getUint16(item.start + item.size - 2, true) === 0);
        const value = decodeUtf16Le(bytes.subarray(item.start, item.start + item.size - 2)).trim();
        const match = /^TVP\(KIRIKIRI\)\s+(Z|2)\s+core(?:\s*\/[^\0]*)?$/iu.exec(value);
        if (match) {modes.add(match[1]!.toUpperCase() === "Z" ? "KIRIKIRI_Z" : "KIRIKIRI2");}
      }
    }
  }
  return modes;
}

export async function resolveKirikiriEngineMode(
  mode: KirikiriEngineMode,
  files: readonly KirikiriMetadataFile[],
  signal?: AbortSignal,
): Promise<NativeMode> {
  signal?.throwIfAborted();
  if (mode !== "AUTO") {return mode;}
  // Project indices already strip the selected project root. Sibling projects,
  // installers and tools in subdirectories must not influence this selection.
  const executables = files.filter(file => !file.path.includes("/") && /\.exe$/iu.test(file.path));
  if (!executables.length || executables.length > MAXIMUM_KIRIKIRI_METADATA_FILES) {return "KIRIKIRI2";}
  const modes = new Set<NativeMode>();
  try {
    for (const file of executables) {for (const found of await executableModes(file, signal)) {modes.add(found);}}
  } catch {
    signal?.throwIfAborted(); return "KIRIKIRI2";
  }
  return modes.size === 1 ? [...modes][0]! : "KIRIKIRI2";
}
