import {createHash} from "node:crypto";
import {open, readdir, readFile, stat} from "node:fs/promises";
import {join, resolve} from "node:path";
import {inflateRawSync, zstdDecompressSync} from "node:zlib";
import {
  createVnTranslationDocument,
  extractNexasScriptSet,
  extractSoftpalTextDat,
  extractTyranoScriptScenario,
  parseNexasPac,
} from "../dist/runtime/index.js";
import {
  decryptPalDollar,
  detectTextDatEncoding,
  normalizeLooseTextDat,
  readPacMember,
  softpalLimits,
} from "./normalization/softpal-codec.mjs";
import {readZipEntries} from "./normalization/web-containers.mjs";

const utf8Decoder = new TextDecoder("utf-8", {fatal: false, ignoreBOM: true});
const compareUtf8 = (left, right) => Buffer.from(left).compare(Buffer.from(right));
const maximumTyranoFileBytes = 16 * 1024 * 1024;
const maximumAsarHeader = 16 * 1024 * 1024;

function isRetromSegment(logicalPath) {
  return logicalPath.split("/").some(part => part.toLowerCase() === ".retrom");
}

async function listDirectoryEntries(rootDir) {
  const entries = [];
  async function walk(relPrefix) {
    const abs = relPrefix ? join(rootDir, relPrefix) : rootDir;
    const dirents = await readdir(abs, {withFileTypes: true});
    for (const dirent of dirents) {
      const rel = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
      if (isRetromSegment(rel)) {continue;}
      if (dirent.isDirectory()) {
        await walk(rel);
      } else if (dirent.isFile()) {
        const info = await stat(join(rootDir, rel));
        entries.push({path: rel, sizeBytes: info.size});
      }
    }
  }
  await walk("");
  return entries.sort((a, b) => compareUtf8(a.path, b.path));
}

async function openLocalDirectorySource(rootDir) {
  const files = await listDirectoryEntries(rootDir);
  return {
    files,
    readBytes: relPath => readFile(join(rootDir, relPath)),
    readPacText: async relPath => {
      const abs = join(rootDir, relPath);
      const info = await stat(abs);
      const handle = await open(abs, "r");
      try {
        return await readPacMember(handle, info.size, "TEXT.DAT");
      } finally {
        await handle.close();
      }
    },
    close: async () => {},
  };
}

async function openLocalZipSource(zipPath) {
  const info = await stat(zipPath);
  const rows = await readZipEntries(
    {path: zipPath, offset: 0, sizeBytes: info.size},
    info.size,
    {allowPrefix: false, errorCode: "RUNTIME_ARCHIVE_INVALID"},
  );
  const byPath = new Map();
  const files = [];
  for (const row of rows) {
    if (isRetromSegment(row.logicalKey)) {continue;}
    byPath.set(row.logicalKey, row);
    files.push({path: row.logicalKey, sizeBytes: row.sizeBytes});
  }
  const handle = await open(zipPath, "r");
  const readSlice = async (offset, length) => {
    const buf = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const res = await handle.read(buf, done, length - done, offset + done);
      if (!res.bytesRead) {throw new Error("RUNTIME_ARCHIVE_INVALID");}
      done += res.bytesRead;
    }
    return buf;
  };
  const readBytes = async relPath => {
    const row = byPath.get(relPath);
    if (!row) {throw new Error("RUNTIME_CONTENT_MISSING");}
    const raw = await readSlice(row.offset, row.compressedBytes);
    return row.deflate ? inflateRawSync(raw) : raw;
  };
  return {
    files: files.sort((a, b) => compareUtf8(a.path, b.path)),
    readBytes,
    readPacText: async relPath => {
      const row = byPath.get(relPath);
      if (!row) {return null;}
      if (!row.deflate) {
        const subHandle = {
          read: (buffer, bufOff, length, pos) => handle.read(buffer, bufOff, length, row.offset + pos),
        };
        return readPacMember(subHandle, row.sizeBytes, "TEXT.DAT");
      }
      const inflated = await readBytes(relPath);
      const memHandle = {
        read: async (buffer, bufOff, length, pos) => {
          const end = Math.min(inflated.length, pos + length);
          const count = Math.max(0, end - pos);
          inflated.copy(buffer, bufOff, pos, end);
          return {bytesRead: count, buffer};
        },
      };
      return readPacMember(memHandle, inflated.length, "TEXT.DAT");
    },
    close: () => handle.close(),
  };
}

function readAsarScenarioFiles(asarBytes) {
  if (asarBytes.length < 16 || asarBytes.readUInt32LE(0) !== 4) {return [];}
  const headerBytes = asarBytes.readUInt32LE(4);
  const payloadBytes = asarBytes.readUInt32LE(8);
  const jsonBytes = asarBytes.readUInt32LE(12);
  if (headerBytes !== payloadBytes + 4 || headerBytes > maximumAsarHeader || jsonBytes > payloadBytes - 4) {
    return [];
  }
  const header = JSON.parse(utf8Decoder.decode(asarBytes.subarray(16, 16 + jsonBytes)));
  const dataStart = 8 + headerBytes;
  const results = [];
  function walk(node, prefix) {
    if (!node || typeof node !== "object" || !node.files) {return;}
    for (const [name, child] of Object.entries(node.files)) {
      const key = prefix ? `${prefix}/${name}` : name;
      if (child?.files) {walk(child, key); continue;}
      if (!key.toLowerCase().startsWith("data/scenario/") || !key.toLowerCase().endsWith(".ks")) {continue;}
      const offset = typeof child?.offset === "string" ? Number(child.offset) : NaN;
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(child?.size)) {continue;}
      if (dataStart + offset + child.size > asarBytes.length) {continue;}
      results.push({path: key, bytes: asarBytes.subarray(dataStart + offset, dataStart + offset + child.size)});
    }
  }
  walk(header, "");
  return results.sort((a, b) => compareUtf8(a.path, b.path));
}

function detectEngine(files, forcedEngine) {
  if (forcedEngine) {return forcedEngine;}
  const lower = files.map(f => f.path.toLowerCase());
  if (lower.some(p => /(?:^|\/)data\.pac$/u.test(p) || /(?:^|\/)text\.dat$/u.test(p))) {
    return "softpal";
  }
  if (lower.some(p => /(?:^|\/)script\.pac$/u.test(p)) ||
      (lower.some(p => /(?:^|\/)script\/[^/]+\.bin$/u.test(p)) && lower.some(p => /(?:^|\/)(?:config\/)?system\.dat$/u.test(p)))) {
    return "nexas";
  }
  if (lower.some(p => /(?:^|\/)data\/scenario\/.+\.ks$/u.test(p) || /(?:^|\/)app\.asar$/u.test(p))) {
    return "tyranoscript";
  }
  throw new Error("Unable to detect supported VN engine (softpal, tyranoscript, or nexas). Pass --engine explicitly.");
}

async function extractSoftpalLocal(source) {
  let plain = null;
  let sourcePath = "TEXT.DAT";
  const pac = source.files.find(f => /(?:^|\/)data\.pac$/iu.test(f.path));
  if (pac) {
    const member = await source.readPacText(pac.path);
    if (member) {
      plain = member.legacyV1 ? member.bytes : decryptPalDollar(member.bytes);
      sourcePath = `${pac.path}/TEXT.DAT`;
    }
  }
  if (!plain) {
    const loose = source.files.find(f => /(?:^|\/)(?:data\/)?text\.dat$/iu.test(f.path));
    if (loose) {
      if (loose.sizeBytes <= 0 || loose.sizeBytes > softpalLimits.textDat) {
        throw new Error("RUNTIME_SOFTPAL_TEXT_INVALID");
      }
      plain = normalizeLooseTextDat(await source.readBytes(loose.path));
      sourcePath = loose.path;
    }
  }
  if (!plain) {throw new Error("RUNTIME_TRANSLATION_SOURCE_MISSING");}
  const encoding = detectTextDatEncoding(plain);
  const {entries, speakers} = extractSoftpalTextDat(plain, encoding);
  return {
    engine: "softpal",
    speakers: Object.fromEntries(speakers.map(name => [name, ""])),
    files: entries.length > 0 ? [{path: sourcePath, entries}] : [],
  };
}

async function extractTyranoLocal(source) {
  const looseKs = source.files.filter(f => /(?:^|\/)data\/scenario\/.+\.ks$/iu.test(f.path));
  const files = [];
  const speakerSet = new Set();
  if (looseKs.length > 0) {
    const marker = "data/scenario/";
    for (const file of looseKs) {
      if (file.sizeBytes <= 0 || file.sizeBytes > maximumTyranoFileBytes) {continue;}
      const text = utf8Decoder.decode(await source.readBytes(file.path));
      const extracted = extractTyranoScriptScenario(text);
      for (const speaker of extracted.speakers) {speakerSet.add(speaker);}
      if (extracted.entries.length > 0) {
        const idx = file.path.toLowerCase().indexOf(marker);
        const rel = idx >= 0 ? file.path.slice(idx) : file.path;
        files.push({path: rel, entries: extracted.entries});
      }
    }
  } else {
    const asar = source.files.find(f => /(?:^|\/)app\.asar$/iu.test(f.path));
    if (!asar) {throw new Error("RUNTIME_TRANSLATION_SOURCE_MISSING");}
    const asarFiles = readAsarScenarioFiles(await source.readBytes(asar.path));
    for (const item of asarFiles) {
      const extracted = extractTyranoScriptScenario(utf8Decoder.decode(item.bytes));
      for (const speaker of extracted.speakers) {speakerSet.add(speaker);}
      if (extracted.entries.length > 0) {
        files.push({path: item.path, entries: extracted.entries});
      }
    }
  }
  return {
    engine: "tyranoscript",
    speakers: Object.fromEntries([...speakerSet].sort().map(name => [name, ""])),
    files,
  };
}

function shallowestNexasRoot(files) {
  const candidates = files
    .filter(f => /(?:^|\/)script\.pac$/iu.test(f.path) || /(?:^|\/)script\/[^/]+\.bin$/iu.test(f.path))
    .map(f => {
      const match = /^(.*\/)?(?:script\.pac|script\/[^/]+\.bin)$/iu.exec(f.path);
      return match?.[1] ?? "";
    });
  if (!candidates.length) {return "";}
  const unique = [...new Set(candidates)];
  const minDepth = Math.min(...unique.map(dir => dir.split("/").length));
  return unique.filter(dir => dir.split("/").length === minDepth).sort(compareUtf8)[0] ?? "";
}

async function extractNexasLocal(source) {
  const root = shallowestNexasRoot(source.files);
  const byLowerName = new Map();
  const zstdOpts = {zstdDecompress: bytes => new Uint8Array(zstdDecompressSync(bytes))};
  const directPacs = source.files
    .filter(f => f.path.startsWith(root) && !f.path.slice(root.length).includes("/") && /\.pac$/iu.test(f.path))
    .sort((a, b) => {
      const rank = p => {
        const base = p.slice(root.length).toLowerCase();
        if (base === "script.pac") {return 0;}
        if (/^update\d*\.pac$/u.test(base)) {return 1;}
        return 2;
      };
      return rank(a.path) - rank(b.path) || compareUtf8(a.path, b.path);
    });
  for (const pacFile of directPacs) {
    const base = pacFile.path.slice(root.length).toLowerCase();
    if (base !== "script.pac" && !/^update\d*\.pac$/u.test(base)) {continue;}
    const pacBytes = await source.readBytes(pacFile.path);
    const archive = parseNexasPac(pacBytes);
    if (!archive) {continue;}
    for (const entry of archive.entries) {
      if (!/\.bin$/iu.test(entry.name)) {continue;}
      const data = archive.readEntry(entry, zstdOpts);
      if (data.length >= 16) {byLowerName.set(entry.name.toLowerCase(), {path: entry.name.toLowerCase(), bytes: data});}
    }
  }
  const looseBins = source.files.filter(f => f.path.startsWith(root) && /^script\/[^/]+\.bin$/iu.test(f.path.slice(root.length)));
  for (const binFile of looseBins) {
    const name = binFile.path.split("/").at(-1).toLowerCase();
    const data = await source.readBytes(binFile.path);
    if (data.length >= 16) {byLowerName.set(name, {path: name, bytes: data});}
  }
  if (byLowerName.size === 0) {throw new Error("RUNTIME_TRANSLATION_SOURCE_MISSING");}
  const extracted = extractNexasScriptSet([...byLowerName.values()]);
  return {
    engine: "nexas",
    speakers: Object.fromEntries(extracted.speakers.map(name => [name, ""])),
    files: extracted.files,
  };
}

export async function extractLocalGame(gamePath, forcedEngine) {
  const absPath = resolve(gamePath);
  const info = await stat(absPath);
  const source = info.isDirectory()
    ? await openLocalDirectorySource(absPath)
    : await openLocalZipSource(absPath);
  try {
    const engine = detectEngine(source.files, forcedEngine);
    const extracted = engine === "softpal"
      ? await extractSoftpalLocal(source)
      : engine === "tyranoscript"
        ? await extractTyranoLocal(source)
        : engine === "nexas"
          ? await extractNexasLocal(source)
          : (() => {throw new Error(`Unsupported engine: ${engine}`);})();
    const hash = createHash("sha256");
    for (const file of source.files) {hash.update(`${file.path}\0${file.sizeBytes}\n`);}
    return createVnTranslationDocument({
      engine: extracted.engine,
      sourceDigest: hash.digest("hex"),
      extractedAt: new Date().toISOString(),
      speakers: extracted.speakers,
      files: extracted.files,
    });
  } finally {
    await source.close();
  }
}
