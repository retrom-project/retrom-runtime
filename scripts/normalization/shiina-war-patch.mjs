import {shiinaProjectRoot} from "../../dist/runtime/index.js";
import {contentStream, openContent} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {normalizationDestination, verifyNormalizationSource} from "./output.mjs";
import {buildOverlayManifestBytes, makeOverlayPaths, overlayPlatformSpec} from "./overlay-manifest.mjs";

const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const WARC_MAGIC = Buffer.from("WARC 1.", "ascii");
const PLAIN_PACKER_SIGS = [Buffer.from("YPK", "ascii"), Buffer.from("YH1", "ascii"), Buffer.from("YLZ", "ascii")];

async function inspectWarcHeader(locator) {
  if (locator.sizeBytes < 8) {return null;}
  const handle = await openContent(locator);
  try {
    const readLen = Math.min(locator.sizeBytes, 16);
    const buf = Buffer.alloc(readLen);
    const {bytesRead} = await handle.read(buf, 0, readLen, 0);
    if (bytesRead < 8 || !buf.subarray(0, 7).equals(WARC_MAGIC)) {return null;}
    const sig = bytesRead >= 15 ? buf.subarray(12, 15) : null;
    const plainFirstEntry = Boolean(sig && PLAIN_PACKER_SIGS.some(prefix => sig.equals(prefix)));
    return {plainFirstEntry};
  } finally {await handle.close();}
}

async function probe(context) {
  let projectRoot;
  try {projectRoot = shiinaProjectRoot(context.files);} catch {return [];}
  if (context.files.some(file => file.logicalKey.startsWith(`${projectRoot}.retrom/launches/`) && file.logicalKey.endsWith(".json"))) {
    return [];
  }
  const rootFiles = context.files.filter(file => {
    if (!file.logicalKey.startsWith(projectRoot) || file.logicalKey.split("/").includes(".retrom")) {return false;}
    return !file.logicalKey.slice(projectRoot.length).includes("/");
  });
  // Base text archives in ShiinaRio are named `<STEM>_T.WAR`; static translation patches ship `<STEM>_T_<suffix>.WAR`.
  const baseTextWars = rootFiles.filter(file => /^[^/]+_T\.WAR$/iu.test(file.logicalKey.slice(projectRoot.length)));
  if (baseTextWars.length !== 1) {return [];}
  const baseHeader = await inspectWarcHeader(requireLocator(context, baseTextWars[0]));
  if (!baseHeader) {return [];}
  const baseRel = baseTextWars[0].logicalKey.slice(projectRoot.length);
  const stem = baseRel.slice(0, -"_T.WAR".length);
  const patchRe = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}_T_([^/]+)\\.WAR$`, "iu");
  const patchWars = [];
  for (const file of rootFiles) {
    const rel = file.logicalKey.slice(projectRoot.length);
    const match = patchRe.exec(rel);
    if (!match) {continue;}
    const patchHeader = await inspectWarcHeader(requireLocator(context, file));
    // Skip repacked WARCs whose entry encryption disagrees with the base archive
    // (e.g. plaintext YPK/YH1/YLZ entries overlaid onto an ExtraCrypt-encrypted game).
    if (patchHeader && patchHeader.plainFirstEntry === baseHeader.plainFirstEntry) {
      patchWars.push({file, suffix: match[1]});
    }
  }
  if (!patchWars.length) {return [];}
  patchWars.sort((a, b) => compare(a.file.logicalKey, b.file.logicalKey));

  const rootFonts = rootFiles
    .filter(file => /\.(?:ttf|otf)$/iu.test(file.logicalKey.slice(projectRoot.length)))
    .sort((a, b) => compare(a.logicalKey, b.logicalKey));
  const sharedFont = rootFonts.length === 1 ? rootFonts[0] : null;

  const claims = new Set(), outputs = new Set(), launches = [];
  for (const patch of patchWars) {
    const id = `war-${patch.suffix}`;
    const {overlayRoot, manifest} = makeOverlayPaths(projectRoot, id);
    const targetWarKey = `${overlayRoot}/${baseRel}`;
    if (!safePath(targetWarKey)) {continue;}
    claims.add(patch.file.logicalKey);
    outputs.add(targetWarKey);
    outputs.add(manifest);
    let fontDestKey = null;
    if (sharedFont) {
      const fontRel = sharedFont.logicalKey.slice(projectRoot.length);
      fontDestKey = `${overlayRoot}/${fontRel}`;
      if (safePath(fontDestKey)) {
        claims.add(sharedFont.logicalKey);
        outputs.add(fontDestKey);
      } else {fontDestKey = null;}
    }
    launches.push({patchFile: patch.file, suffix: patch.suffix, targetWarKey, fontFile: fontDestKey ? sharedFont : null, fontDestKey, overlayRoot, manifest});
  }
  if (!launches.length) {return [];}
  return [{
    format: "shiina-war-patch",
    claims: [...claims].sort(compare),
    outputs: [...outputs].sort(compare),
    preserveClaims: true,
    shiinaWar: {projectRoot, launches},
  }];
}

async function convert(context, plan) {
  const {projectRoot, launches} = plan.shiinaWar;
  const spec = overlayPlatformSpec("shiina");
  const files = [];
  let verifiedEntries = 0;
  for (const launch of launches) {
    const written = [], sourceFiles = [launch.patchFile];
    const warLoc = requireLocator(context, launch.patchFile);
    await verifyNormalizationSource(warLoc, launch.patchFile.sha256, context.signal);
    const warOut = await normalizationDestination(context, launch.targetWarKey, contentStream(warLoc, {signal: context.signal}));
    if (warOut.sizeBytes !== launch.patchFile.sizeBytes || warOut.sha256 !== launch.patchFile.sha256) {
      throw new Error("RUNTIME_CONTENT_CHANGED");
    }
    written.push(warOut);
    files.push(warOut);
    if (launch.fontFile && launch.fontDestKey) {
      const fontLoc = requireLocator(context, launch.fontFile);
      await verifyNormalizationSource(fontLoc, launch.fontFile.sha256, context.signal);
      const fontOut = await normalizationDestination(context, launch.fontDestKey, contentStream(fontLoc, {signal: context.signal}));
      if (fontOut.sizeBytes !== launch.fontFile.sizeBytes || fontOut.sha256 !== launch.fontFile.sha256) {
        throw new Error("RUNTIME_CONTENT_CHANGED");
      }
      written.push(fontOut);
      files.push(fontOut);
      sourceFiles.push(launch.fontFile);
    }
    verifiedEntries += written.length;
    const manifestBytes = buildOverlayManifestBytes({
      spec,
      projectRoot,
      overlayRoot: launch.overlayRoot,
      writtenFiles: written,
      sourceFiles,
      label: `汉化资源补丁 (${launch.suffix})`,
    });
    files.push(await normalizationDestination(context, launch.manifest, [manifestBytes]));
  }
  return {files, summary: {archiveCount: launches.length, verifiedEntries}};
}

export const shiinaWarPatch = Object.freeze({
  id: "shiina-war-patch",
  version: 1,
  phase: "resource",
  priority: 120,
  platforms: ["shiina"],
  formats: ["shiina-war-patch"],
  probe,
  convert,
});
