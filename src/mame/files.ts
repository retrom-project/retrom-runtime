import {sha256} from "@noble/hashes/sha2.js";
import {bytesToHex} from "@noble/hashes/utils.js";
import {materializeFileBytes, type AdapterContentOptions} from "../provider/content-inputs.js";
import type {FileSource, MameCore, MameParameters} from "./core.js";
import {profiles, validGameSize, validateGame} from "./profiles.js";
import {parentStateIdentity} from "./state.js";
import {unzipSync} from "fflate";

export type ArcadeRangeEntry = {
  path: string;
  role: "game" | "parent" | "external" | "media";
  purpose: "GAME" | "FIRMWARE";
  source: FileSource;
};

export type PlannedArcadeContent = {
  files: {path: string; bytes: Uint8Array}[];
  rangeFiles: ArcadeRangeEntry[];
  identity: string;
};

const sha256Pattern = /^[0-9a-f]{64}$/u;
const archiveNamePattern = /^[a-z0-9_]{1,32}\.zip$/u;
const mediaPathPattern = /^[a-z0-9_]{1,32}\/[^/\\]+\.chd$/iu;

export async function mountFiles(core: Pick<MameCore, "FS">, config: Extract<MameParameters, {arcade?: false}>, content: AdapterContentOptions) {
  const profile = profiles[config.machine];
  if (!validGameSize(config.machine, config.game.sizeBytes) || config.bios.length !== profile.firmware.length ||
    !profile.firmware.every(bios => config.bios.filter(file => file.logicalName === bios.name && file.sizeBytes === bios.size).length === 1)) {throw new Error("MAME_CONTENT_INVALID");}
  const inputs = [config.game, ...config.bios], ready = inputs.map(() => 0);
  const total = inputs.reduce((sum, file) => sum + file.sizeBytes, 0);
  const bytes = await Promise.all(inputs.map((file, i) => materializeFileBytes(content.contentSession, file,
    content.contentSession.inputPolicy(i ? "external" : "game"), i ? "FIRMWARE" : "GAME", content.signal,
    progress => {ready[i] = progress.readyBytes; content.reportProgress?.({phase: "PROJECT_CONTENT", loadedBytes: ready.reduce((a, b) => a + b, 0), totalBytes: total});})));
  const game = cartridgeBytes(config.machine, bytes[0]);
  validateGame(config.machine, game);
  core.FS.mkdirTree("/content");
  for (const bios of profile.firmware) {
    core.FS.mkdirTree(`/content/${bios.directory}`);
    core.FS.writeFile(`/content/${bios.directory}/${bios.name}`, bytes[config.bios.findIndex(file => file.logicalName === bios.name) + 1]);
  }
  core.FS.writeFile(profile.path, game);
  // Native images are read-only. Disk II retries READ after a denied READ|WRITE.
  core.FS.chmod(profile.path, 0o444); core.FS.ignorePermissions = false;
  const command = `${profile.arguments} -rompath /content -skip_gameinfo -nothrottle`;
  core.FS.writeFile("/content/boot.cmd", new TextEncoder().encode(command));
  const identity = [config.machine, config.game.sha256, ...config.bios.map(file => `${file.logicalName}:${file.sha256}`).sort()].join("\n");
  return bytesToHex(sha256(new TextEncoder().encode(identity)));
}

function cartridgeBytes(machine: string, bytes: Uint8Array): Uint8Array {
  if (machine !== "sg1000" && machine !== "coleco") {return bytes;}
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 3 || bytes[3] !== 4) {return bytes;}
  let entries: Record<string, Uint8Array>, count = 0;
  try {entries = unzipSync(bytes, {filter: entry => {
    count++;
    if (count > 1 || entry.originalSize > 65536) {throw new Error("MAME_CONTENT_INVALID");}
    return true;
  }});} catch {throw new Error("MAME_CONTENT_INVALID");}
  const files = Object.entries(entries);
  if (files.length !== 1) {throw new Error("MAME_CONTENT_INVALID");}
  const [name, game] = files[0];
  const extension = machine === "sg1000" ? ".sg" : ".col";
  if (name.length > 255 || name.includes("/") || name.includes("\\") || !name.toLowerCase().endsWith(extension)) {
    throw new Error("MAME_CONTENT_INVALID");
  }
  return game;
}

function validSource(file: FileSource, minSize: number) {
  return Number.isSafeInteger(file.sizeBytes) && file.sizeBytes >= minSize && sha256Pattern.test(file.sha256);
}

function addEntry(mounted: Set<string>, rangeFiles: ArcadeRangeEntry[], entry: ArcadeRangeEntry, minSize: number) {
  if (mounted.has(entry.path) || !validSource(entry.source, minSize)) {throw new Error("MAME_CONTENT_INVALID");}
  mounted.add(entry.path);
  rangeFiles.push(entry);
}

export function planArcadeContent(config: Extract<MameParameters, {arcade: true}>): PlannedArcadeContent {
  const media = config.media ?? [];
  if (!/^[a-z0-9_]{1,32}$/u.test(config.machine) ||
    config.parents.length > 32 || config.deviceBios.length > 64 || media.length > 31) {
    throw new Error("MAME_CONTENT_INVALID");
  }
  const mounted = new Set<string>(), rangeFiles: ArcadeRangeEntry[] = [];
  addEntry(mounted, rangeFiles, {path: `${config.machine}.zip`, role: "game", purpose: "GAME", source: config.game}, 22);
  const parentDigests: Record<string, string> = {};
  for (const file of config.parents) {
    if (!archiveNamePattern.test(file.virtualPath)) {throw new Error("MAME_CONTENT_INVALID");}
    addEntry(mounted, rangeFiles, {path: file.virtualPath, role: "parent", purpose: "GAME", source: file}, 1);
    parentDigests[file.virtualPath] = file.sha256;
  }
  for (const file of config.deviceBios) {
    if (!archiveNamePattern.test(file.logicalName) || file.virtualPath !== `content/roms/${file.logicalName}`) {
      throw new Error("MAME_CONTENT_INVALID");
    }
    addEntry(mounted, rangeFiles, {path: file.logicalName, role: "external", purpose: "FIRMWARE", source: file}, 22);
  }
  for (const file of media) {
    if (!mediaPathPattern.test(file.virtualPath) || file.virtualPath.includes("..")) {throw new Error("MAME_CONTENT_INVALID");}
    addEntry(mounted, rangeFiles, {path: file.virtualPath, role: "media", purpose: "GAME", source: file}, 1);
  }
  const parentIdentity = config.parents.length ? parentStateIdentity(parentDigests) : "";
  const writable = media.length ? " -diff_directory /content/session/diff -nvram_directory /content/session/nvram" : "";
  const files = [{path: "/content/boot.cmd", bytes: new TextEncoder().encode(`${config.machine} -rompath /content/roms -skip_gameinfo -nothrottle${writable}`)}];
  const mediaIdentity = media.map(file => `${file.virtualPath}:${file.sha256}`).sort().join("\n");
  const identity = [config.machine, config.game.sha256, parentIdentity, mediaIdentity,
    ...config.deviceBios.map(file => `${file.virtualPath}:${file.sha256}`).sort()].join("\n");
  return {files, rangeFiles, identity: bytesToHex(sha256(new TextEncoder().encode(identity)))};
}
