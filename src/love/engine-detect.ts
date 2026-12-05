import {inflateSync} from "fflate";

export const loveEngineVersions = ["auto", "love11", "love12"] as const;
export type LoveEngineOption = (typeof loveEngineVersions)[number];
export type ResolvedLoveEngine = "love11" | "love12";

export type LoveManifestEntry = {path: string; sizeBytes: number};
export type LoveRangeReader = (path: string, offset: number, length: number) => Promise<Uint8Array> | Uint8Array;

const maxConfReadBytes = 8192;
const maxZipTailBytes = 65557;
const maxZipCentralDirectoryBytes = 2 * 1024 * 1024;
const maxZipDeflateCompBytes = 64 * 1024;
const maxZipDeflateUncompBytes = 256 * 1024;

function matchLongBracket(text: string, index: number): number {
  if (text[index] !== "[") {return -1;}
  let cursor = index + 1;
  while (text[cursor] === "=") {cursor += 1;}
  return text[cursor] === "[" ? cursor - index - 1 : -1;
}

function findLongBracketEnd(text: string, start: number, level: number): number {
  const closing = `]${"=".repeat(level)}]`;
  const end = text.indexOf(closing, start);
  return end === -1 ? text.length : end + closing.length;
}

export function stripLuaComments(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (ch === '"' || ch === "'") {
      const start = index;
      index += 1;
      while (index < text.length) {
        if (text[index] === "\\") {index += 2; continue;}
        if (text[index] === ch) {index += 1; break;}
        index += 1;
      }
      out += text.slice(start, index);
      continue;
    }
    if (ch === "[") {
      const level = matchLongBracket(text, index);
      if (level >= 0) {
        const end = findLongBracketEnd(text, index + level + 2, level);
        out += text.slice(index, end);
        index = end;
        continue;
      }
    }
    if (ch === "-" && text[index + 1] === "-") {
      const level = matchLongBracket(text, index + 2);
      if (level >= 0) {
        index = findLongBracketEnd(text, index + 4 + level, level);
        out += " ";
        continue;
      }
      const nl = text.indexOf("\n", index + 2);
      index = nl === -1 ? text.length : nl;
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
}

const versionValuePattern = String.raw`(?:["']|\[=*\[)\s*(\d+)\.\d+`;

export function parseLoveMajorVersion(text: string): number | null {
  const cleaned = stripLuaComments(text.replace(/^\uFEFF/u, ""));
  const paramMatch = cleaned.match(/\blove\s*\.\s*conf\s*(?:=\s*function\s*)?\(\s*([A-Za-z_]\w*)/u);
  if (paramMatch) {
    const param = paramMatch[1];
    const specific = cleaned.match(new RegExp(String.raw`(?:^|[^\w.])${param}\s*\.\s*version\s*=\s*${versionValuePattern}`, "u"));
    if (specific) {return Number(specific[1]);}
  }
  const fieldMatch = cleaned.match(new RegExp(String.raw`(?:^|[^\w.])[A-Za-z_]\w*\s*\.\s*version\s*=\s*${versionValuePattern}`, "u"));
  if (fieldMatch) {return Number(fieldMatch[1]);}
  const bareMatch = cleaned.match(new RegExp(String.raw`\bversion\s*=\s*${versionValuePattern}`, "u"));
  return bareMatch ? Number(bareMatch[1]) : null;
}

export function parseLoveConfBytes(bytes: Uint8Array): number | null {
  if (bytes.byteLength >= 3 && bytes[0] === 0x1b && bytes[1] === 0x4c && bytes[2] === 0x4a) {
    return null;
  }
  if (bytes.byteLength >= 4 && bytes[0] === 0x1b && bytes[1] === 0x4c && bytes[2] === 0x75 && bytes[3] === 0x61) {
    return null;
  }
  return parseLoveMajorVersion(new TextDecoder("utf-8").decode(bytes));
}

type ZipConfRecord = {
  method: number;
  compSize: number;
  uncompSize: number;
  localOffset: number;
};

function findZipEocd(tail: Uint8Array): {cdSize: number; cdOffset: number} | null {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  for (let pos = tail.byteLength - 22; pos >= 0; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50 && view.getUint16(pos + 20, true) === tail.byteLength - (pos + 22)) {
      return {cdSize: view.getUint32(pos + 12, true), cdOffset: view.getUint32(pos + 16, true)};
    }
  }
  return null;
}

function findConfEntryInCentralDirectory(cd: Uint8Array): ZipConfRecord | null {
  const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const decoder = new TextDecoder("utf-8");
  let cursor = 0;
  while (cursor + 46 <= cd.byteLength && view.getUint32(cursor, true) === 0x02014b50) {
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const next = cursor + 46 + nameLen + extraLen + commentLen;
    if (next > cd.byteLength) {return null;}
    const name = decoder.decode(cd.subarray(cursor + 46, cursor + 46 + nameLen));
    const record: ZipConfRecord = {
      method: view.getUint16(cursor + 10, true),
      compSize: view.getUint32(cursor + 20, true),
      uncompSize: view.getUint32(cursor + 24, true),
      localOffset: view.getUint32(cursor + 42, true),
    };
    cursor = next;
    if (name.toLowerCase() === "conf.lua") {return record;}
  }
  return null;
}

async function readZipEntryHead(
  entry: LoveManifestEntry,
  record: ZipConfRecord,
  readRange: LoveRangeReader,
): Promise<Uint8Array | null> {
  const {method, compSize, uncompSize, localOffset} = record;
  if (uncompSize === 0 || compSize === 0xffffffff || localOffset === 0xffffffff || localOffset + 30 > entry.sizeBytes) {
    return null;
  }
  const localHeader = await readRange(entry.path, localOffset, 30);
  const localView = new DataView(localHeader.buffer, localHeader.byteOffset, localHeader.byteLength);
  if (localView.getUint32(0, true) !== 0x04034b50) {return null;}
  const dataOffset = localOffset + 30 + localView.getUint16(26, true) + localView.getUint16(28, true);
  if (method === 0) {
    const readLen = Math.min(compSize, maxConfReadBytes);
    return dataOffset + readLen <= entry.sizeBytes ? await readRange(entry.path, dataOffset, readLen) : null;
  }
  if (method === 8 && compSize <= maxZipDeflateCompBytes && uncompSize <= maxZipDeflateUncompBytes &&
    dataOffset + compSize <= entry.sizeBytes) {
    const compressed = await readRange(entry.path, dataOffset, compSize);
    const inflated = inflateSync(compressed, {out: new Uint8Array(uncompSize)});
    return inflated.subarray(0, Math.min(inflated.byteLength, maxConfReadBytes));
  }
  return null;
}

async function readConfFromLoveArchive(
  entry: LoveManifestEntry,
  readRange: LoveRangeReader,
): Promise<Uint8Array | null> {
  if (entry.sizeBytes < 22) {return null;}
  const tailLen = Math.min(entry.sizeBytes, maxZipTailBytes);
  const tailOffset = entry.sizeBytes - tailLen;
  const tail = await readRange(entry.path, tailOffset, tailLen);
  const eocd = findZipEocd(tail);
  if (!eocd || eocd.cdSize === 0 || eocd.cdSize === 0xffffffff || eocd.cdOffset === 0xffffffff ||
    eocd.cdSize > maxZipCentralDirectoryBytes || eocd.cdOffset + eocd.cdSize > entry.sizeBytes) {
    return null;
  }
  const cd = eocd.cdOffset >= tailOffset
    ? tail.subarray(eocd.cdOffset - tailOffset, eocd.cdOffset - tailOffset + eocd.cdSize)
    : await readRange(entry.path, eocd.cdOffset, eocd.cdSize);
  const record = findConfEntryInCentralDirectory(cd);
  return record ? readZipEntryHead(entry, record, readRange) : null;
}

export async function resolveLoveEngine(
  option: LoveEngineOption,
  files: readonly LoveManifestEntry[],
  readRange?: LoveRangeReader,
): Promise<ResolvedLoveEngine> {
  if (option === "love11" || option === "love12") {return option;}
  if (!readRange) {return "love11";}

  const conf = files.find(file => file.path.toLowerCase() === "conf.lua");
  if (conf && conf.sizeBytes > 0) {
    try {
      const bytes = await readRange(conf.path, 0, Math.min(conf.sizeBytes, maxConfReadBytes));
      const major = parseLoveConfBytes(bytes);
      return major !== null && major >= 12 ? "love12" : "love11";
    } catch {
      return "love11";
    }
  }

  const hasRootMain = files.some(file => file.path.toLowerCase() === "main.lua");
  if (!hasRootMain) {
    const rootLoves = files.filter(file => !file.path.includes("/") && file.path.toLowerCase().endsWith(".love"));
    if (rootLoves.length === 1 && rootLoves[0].sizeBytes >= 22) {
      try {
        const bytes = await readConfFromLoveArchive(rootLoves[0], readRange);
        if (bytes) {
          const major = parseLoveConfBytes(bytes);
          return major !== null && major >= 12 ? "love12" : "love11";
        }
      } catch {
        return "love11";
      }
    }
  }

  return "love11";
}
