import {catSystem2ProjectRoot} from "../../dist/runtime/index.js";
import {contentStream, openContent, readContent} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {readLocatorRange} from "./artemis-pfs.mjs";
import {detectCatSystem2ProjectTextEncoding} from "./catsystem2-encoding.mjs";
import {readEnigma} from "./enigma-codec.mjs";
import {enigmaLayout} from "./enigma-pe.mjs";
import {normalizationDestination, verifyNormalizationSource} from "./output.mjs";
import {buildOverlayManifestBytes, makeOverlayPaths, overlayPlatformSpec} from "./overlay-manifest.mjs";
import {findActiveUifConfig} from "./uif-patch.mjs";

const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const PATCH_ID = "font-patch";
const MAX_INI_BYTES = 64 * 1024;
const MAX_HOOK_DLL_BYTES = 4 * 1024 * 1024;
const MAX_IMPORT_DESCRIPTORS = 64;
const MAX_THUNKS_PER_DLL = 512;

const FONT_MAGICS = [
  Buffer.from([0x00, 0x01, 0x00, 0x00]),
  Buffer.from("OTTO", "ascii"),
  Buffer.from("ttcf", "ascii"),
  Buffer.from("true", "ascii"),
];

const FONT_HOOK_IMPORTS = new Set([
  "CreateFontA",
  "CreateFontW",
  "CreateFontIndirectA",
  "CreateFontIndirectW",
]);

const STANDARD_DLL_RE = /^(?:cs2_debug_ex|emotedriver(?:_x64)?|d3dx9_\d+|d3dcompiler_\d+|xinput[\d_]+|xaudio[\d_]+|msvcr\d+|msvcp\d+|vcruntime\d+|ucrtbase|api-ms-win-.+|steam_api(?:64)?|ogg|vorbis.*|zlib.*|libpng.*|libwebp.*|ffmpeg.*|avcodec.*|avformat.*|avutil.*|swscale.*|swresample.*)\.dll$/iu;

function directFiles(files, dir, pattern) {
  return files
    .filter(file => file.logicalKey.startsWith(dir) && !file.logicalKey.split("/").includes(".retrom") &&
      !file.logicalKey.slice(dir.length).includes("/") && pattern.test(file.logicalKey.slice(dir.length)))
    .sort((a, b) => compare(a.logicalKey, b.logicalKey));
}

async function isValidFontFile(context, file) {
  if (file.sizeBytes < 12) {return false;}
  const head = await readLocatorRange(requireLocator(context, file), 0, 4);
  return FONT_MAGICS.some(magic => head.length >= 4 && head.subarray(0, 4).equals(magic));
}

function parseHookFontIni(raw) {
  const text = Buffer.isBuffer(raw) ? raw.toString("latin1") : Buffer.from(raw).toString("latin1");
  let inHookFont = false, hasHookFont = false, fontName = "";
  for (const rawLine of text.split(/\r\n|\r|\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) {continue;}
    const section = /^\[([^\]]+)\]$/u.exec(line);
    if (section) {
      inHookFont = section[1].trim().toLowerCase() === "hookfont";
      if (inHookFont) {hasHookFont = true;}
      continue;
    }
    if (!inHookFont) {continue;}
    const eq = line.indexOf("=");
    if (eq <= 0) {continue;}
    const key = line.slice(0, eq).trim().toLowerCase();
    if (key !== "fontname") {continue;}
    let value = line.slice(eq + 1).replace(/\s*[;#].*$/u, "").trim();
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1).trim();
    }
    if (value) {fontName = value;}
  }
  return hasHookFont ? {fontName} : null;
}

async function matchHookFontIni(context, projectRoot, validFonts) {
  const inis = directFiles(context.files, projectRoot, /\.ini$/iu)
    .filter(file => file.sizeBytes > 0 && file.sizeBytes <= MAX_INI_BYTES)
    .sort((a, b) => {
      const aFont = a.logicalKey.slice(projectRoot.length).toLowerCase() === "font.ini" ? 0 : 1;
      const bFont = b.logicalKey.slice(projectRoot.length).toLowerCase() === "font.ini" ? 0 : 1;
      return aFont - bFont || compare(a.logicalKey, b.logicalKey);
    });
  for (const iniFile of inis) {
    context.signal?.throwIfAborted();
    const raw = await readContent(requireLocator(context, iniFile));
    const parsed = parseHookFontIni(raw);
    if (!parsed) {continue;}
    if (parsed.fontName) {
      const needle = parsed.fontName.toLowerCase();
      const byName = validFonts.find(font => {
        const rel = font.logicalKey.slice(projectRoot.length).toLowerCase();
        const stem = rel.replace(/\.(?:ttf|otf)$/u, "");
        return rel === needle || stem === needle;
      });
      if (byName) {return {font: byName, iniFile};}
    }
    if (validFonts.length === 1) {return {font: validFonts[0], iniFile};}
  }
  return null;
}

function sectionRemainingAtRva(pe, rva) {
  const sec = pe.sections.findLast(s => rva >= s.rva && rva < s.rva + s.virtual);
  if (!sec) {return {raw: -1, avail: 0};}
  const offset = rva - sec.rva;
  return offset < sec.length ? {raw: sec.raw + offset, avail: sec.length - offset} : {raw: -1, avail: 0};
}

async function readPeImportName(handle, size, pe, hintNameRva, signal) {
  const {raw, avail} = sectionRemainingAtRva(pe, hintNameRva);
  if (raw < 0 || avail < 4) {return null;}
  const take = Math.min(48, avail);
  const bytes = await readEnigma(handle, size, raw, take, signal);
  const end = bytes.indexOf(0, 2);
  if (end <= 2) {return null;}
  return bytes.subarray(2, end).toString("ascii");
}

async function dllImportsFontHook(context, dllFile) {
  const locator = requireLocator(context, dllFile);
  const handle = await openContent(locator);
  try {
    const pe = await enigmaLayout(handle, locator.sizeBytes, context.signal);
    const importDir = pe?.directory(1);
    if (!pe || !importDir?.rva || importDir.size < 20) {return false;}
    const width = pe.is64 ? 8 : 4;
    for (let i = 0; i < MAX_IMPORT_DESCRIPTORS; i++) {
      const descRaw = pe.fromRva(importDir.rva + i * 20, 20);
      if (descRaw < 0) {break;}
      const desc = await readEnigma(handle, locator.sizeBytes, descRaw, 20, context.signal);
      const iltRva = desc.readUInt32LE(0), nameRva = desc.readUInt32LE(12), iatRva = desc.readUInt32LE(16);
      if (iltRva === 0 && nameRva === 0 && iatRva === 0) {break;}
      const thunkTableRva = iltRva || iatRva;
      if (!thunkTableRva) {continue;}
      for (let j = 0; j < MAX_THUNKS_PER_DLL; j++) {
        const thunkRaw = pe.fromRva(thunkTableRva + j * width, width);
        if (thunkRaw < 0) {break;}
        const thunkBytes = await readEnigma(handle, locator.sizeBytes, thunkRaw, width, context.signal);
        let hintNameRva = 0;
        if (pe.is64) {
          const val = thunkBytes.readBigUInt64LE(0);
          if (val === 0n) {break;}
          if ((val & 0x8000000000000000n) !== 0n) {continue;}
          if (val > 0x7fffffffn) {continue;}
          hintNameRva = Number(val);
        } else {
          const val = thunkBytes.readUInt32LE(0);
          if (val === 0) {break;}
          if ((val & 0x80000000) !== 0) {continue;}
          hintNameRva = val;
        }
        const importName = await readPeImportName(handle, locator.sizeBytes, pe, hintNameRva, context.signal);
        if (importName && FONT_HOOK_IMPORTS.has(importName)) {return true;}
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

async function findFontHookDll(context, projectRoot) {
  const dlls = directFiles(context.files, projectRoot, /\.dll$/iu)
    .filter(file => {
      const rel = file.logicalKey.slice(projectRoot.length);
      return file.sizeBytes >= 64 && file.sizeBytes <= MAX_HOOK_DLL_BYTES && !STANDARD_DLL_RE.test(rel);
    });
  for (const dll of dlls) {
    context.signal?.throwIfAborted();
    if (await dllImportsFontHook(context, dll)) {return dll;}
  }
  return null;
}

async function probe(context) {
  let projectRoot;
  try {projectRoot = catSystem2ProjectRoot(context.files);} catch {return [];}
  const launchPrefix = `${projectRoot}.retrom/launches/`;
  if (context.files.some(file => file.logicalKey.startsWith(launchPrefix) && file.logicalKey.endsWith(".json"))) {
    return [];
  }
  if (await findActiveUifConfig(context, projectRoot, true)) {return [];}

  const rootFontCandidates = directFiles(context.files, projectRoot, /\.(?:ttf|otf)$/iu);
  if (!rootFontCandidates.length) {return [];}
  const validFonts = [];
  for (const font of rootFontCandidates) {
    context.signal?.throwIfAborted();
    if (await isValidFontFile(context, font)) {validFonts.push(font);}
  }
  if (!validFonts.length) {return [];}

  let selectedFont = null, triggerIni = null, hookDll = null, encodingInfo = null;
  const iniMatch = await matchHookFontIni(context, projectRoot, validFonts);
  if (iniMatch) {
    selectedFont = iniMatch.font;
    triggerIni = iniMatch.iniFile;
  } else if (validFonts.length === 1) {
    hookDll = await findFontHookDll(context, projectRoot);
    encodingInfo = await detectCatSystem2ProjectTextEncoding(context, projectRoot, context.signal);
    const hasPatchedScripts = encodingInfo.textEncoding === "gbk" ||
      encodingInfo.textEncoding === "utf8" ||
      encodingInfo.isFontRemappedCp932;
    if (hookDll || hasPatchedScripts) {
      selectedFont = validFonts[0];
    }
  }
  if (!selectedFont) {return [];}

  encodingInfo ??= await detectCatSystem2ProjectTextEncoding(context, projectRoot, context.signal);
  const {overlayRoot, manifest: manifestKey} = makeOverlayPaths(projectRoot, PATCH_ID);
  const fontRel = selectedFont.logicalKey.slice(projectRoot.length);
  const destFontKey = `${overlayRoot}/${fontRel}`;
  if (destFontKey.slice(projectRoot.length).length > 240 || !safePath(destFontKey)) {return [];}

  const sourceFiles = [selectedFont, ...(triggerIni ? [triggerIni] : []), ...(hookDll ? [hookDll] : [])]
    .sort((a, b) => compare(a.logicalKey, b.logicalKey));
  const claims = [...new Set(sourceFiles.map(file => file.logicalKey))].sort(compare);
  const outputs = [destFontKey, manifestKey].sort(compare);

  return [{
    format: "catsystem2-font-patch",
    claims,
    outputs,
    preserveClaims: true,
    fontPatch: {
      projectRoot,
      overlayRoot,
      manifestKey,
      fontFile: selectedFont,
      destFontKey,
      sourceFiles,
      textEncoding: encodingInfo.textEncoding,
    },
  }];
}

async function convert(context, plan) {
  const {projectRoot, overlayRoot, manifestKey, fontFile, destFontKey, sourceFiles, textEncoding} = plan.fontPatch;
  for (const source of sourceFiles) {
    await verifyNormalizationSource(requireLocator(context, source), source.sha256, context.signal);
  }
  const fontLocator = requireLocator(context, fontFile);
  const copiedFont = await normalizationDestination(context, destFontKey, contentStream(fontLocator, {signal: context.signal}));
  if (copiedFont.sizeBytes !== fontFile.sizeBytes || copiedFont.sha256 !== fontFile.sha256) {
    throw new Error("RUNTIME_CONTENT_CHANGED");
  }
  const spec = overlayPlatformSpec("catsystem2");
  const manifestBytes = buildOverlayManifestBytes({
    spec,
    projectRoot,
    overlayRoot,
    writtenFiles: [copiedFont],
    sourceFiles,
    textEncoding,
    fontPath: destFontKey,
    label: "中文字体补丁",
  });
  const manifestFile = await normalizationDestination(context, manifestKey, [manifestBytes]);
  return {
    files: [copiedFont, manifestFile],
    summary: {archiveCount: 1, verifiedEntries: 1},
  };
}

export const catsystem2FontPatch = Object.freeze({
  id: "catsystem2-font-patch",
  version: 1,
  phase: "resource",
  priority: 125,
  platforms: ["catsystem2"],
  formats: ["catsystem2-font-patch"],
  probe,
  convert,
});
