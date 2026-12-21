// @vitest-environment node
import {afterEach, describe, expect, it} from "vitest";
import {createHash} from "node:crypto";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {zstdCompressSync} from "node:zlib";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {defaultKirikiriPatchOptions, kirikiriPatchLaunches} from "../src/runtime/kirikiri-patches.js";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})));});
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const u64 = (value: number) => {const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); return b;};
const chunk = (tag: string, body: Buffer) => Buffer.concat([Buffer.from(tag, "ascii"), u64(body.length), body]);

function buildXpck(entries: Array<{name: string; data: Buffer; compress?: boolean}>, {flags = 0, version = 1} = {}): Buffer {
  const bodies: Buffer[] = [];
  const fileChunks: Buffer[] = [];
  let offset = 14;
  for (const entry of entries) {
    const compress = entry.compress ?? true;
    const stored = compress ? zstdCompressSync(entry.data) : entry.data;
    bodies.push(stored);
    const nameBytes = Buffer.from(entry.name, "utf8");
    const info = Buffer.alloc(14 + nameBytes.length);
    info.writeUInt32LE(0, 0);
    info.writeUInt32LE(entry.data.length, 4);
    info.writeUInt32LE(stored.length, 8);
    info.writeUInt16LE(nameBytes.length, 12);
    nameBytes.copy(info, 14);
    const segm = Buffer.alloc(16);
    segm.writeUInt32LE(compress ? 2 : 0, 0);
    segm.writeUInt32LE(offset, 4);
    segm.writeUInt32LE(entry.data.length, 8);
    segm.writeUInt32LE(stored.length, 12);
    offset += stored.length;
    fileChunks.push(chunk("File", Buffer.concat([chunk("info", info), chunk("segm", segm)])));
  }
  const indexRaw = Buffer.concat(fileChunks);
  const indexPacked = zstdCompressSync(indexRaw);
  const head = Buffer.alloc(14);
  head.write("XPCK", 0, "ascii");
  head.writeUInt32BE(version, 4);
  head.writeUInt16LE(flags, 8);
  head.writeUInt32LE(offset, 10);
  const idxHead = Buffer.concat([Buffer.from([2]), u64(indexPacked.length), u64(indexRaw.length)]);
  return Buffer.concat([head, ...bodies, idxHead, indexPacked]);
}

async function run(members: Record<string, Buffer>) {
  const root = await mkdtemp(join(tmpdir(), "xpck-norm-")); roots.push(root);
  const outputRoot = join(root, "output"); await mkdir(outputRoot);
  const files = [], locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
  let idx = 0;
  for (const [logicalKey, bytes] of Object.entries(members)) {
    const path = join(root, `src-${idx++}`); await writeFile(path, bytes);
    files.push({logicalKey, name: logicalKey.split("/").at(-1)!, sha256: sha(bytes), sizeBytes: bytes.length});
    locators[logicalKey] = {path, offset: 0, sizeBytes: bytes.length};
  }
  const result = await runNormalization({platformId: "kirikiri", files, locators, outputRoot}, normalizers);
  const evidence: Record<string, {text: string}> = {};
  for (const file of result.files) {
    if (file.logicalKey.includes(".retrom/launches/") && file.path) {
      evidence[file.logicalKey] = {text: await readFile(file.path, "utf8")};
    }
  }
  return {result, evidence, outputRoot};
}

describe("XPCK resource patch normalization", () => {
  it("groups DLL-declared XPCK packs in declared order into one verified patch overlay", async () => {
    const moviePck = buildXpck([{name: "op.wmv", data: Buffer.from("raw-movie"), compress: false}, {name: "shared.tjs", data: Buffer.from("old")}]);
    const mainPck = buildXpck([{name: "shared.tjs", data: Buffer.from("new-translated")}, {name: "sub\\scene.ks", data: Buffer.from("*start\nhello")}]);
    const dll = Buffer.concat([
      Buffer.from("MZ" + "\0".repeat(64)),
      Buffer.from('{"PatchSettings": {"EnablePatch": true, "PatchPacks": ["mod_movie.pck", "mod.pck"]}}\0'),
    ]);
    const {result, evidence, outputRoot} = await run({
      "data.xp3": Buffer.from("ordinary"),
      "mod_movie.pck": moviePck,
      "mod.pck": mainPck,
      "mod.dll": dll,
    });
    expect(defaultKirikiriPatchOptions({files: result.files, evidence, entryFile: "data.xp3"}))
      .toEqual({overlayRoot: ".retrom/patches/mod.dll"});
    const launches = kirikiriPatchLaunches({files: result.files, evidence, configuration: {content: {kind: "KIRIKIRI_PROJECT", entryFile: "data.xp3"}}});
    expect(launches.items.map(item => item.id)).toEqual(["original", ".retrom/patches/mod.dll"]);
    expect(await readFile(join(outputRoot, ".retrom/patches/mod.dll/shared.tjs"), "utf8")).toBe("new-translated");
    expect(await readFile(join(outputRoot, ".retrom/patches/mod.dll/op.wmv"), "utf8")).toBe("raw-movie");
    expect(await readFile(join(outputRoot, ".retrom/patches/mod.dll/sub/scene.ks"), "utf8")).toBe("*start\nhello");
  });

  it("extracts a standalone unencrypted XPCK and fails closed on encrypted flags", async () => {
    const pck = buildXpck([{name: "patch.tjs", data: Buffer.from("standalone")}]);
    const {result, evidence} = await run({"data.xp3": Buffer.from("ordinary"), "patch.pck": pck});
    expect(defaultKirikiriPatchOptions({files: result.files, evidence, entryFile: "data.xp3"}))
      .toEqual({overlayRoot: ".retrom/patches/patch.pck"});

    const encrypted = buildXpck([{name: "a.tjs", data: Buffer.from("x")}], {flags: 1});
    await expect(run({"data.xp3": Buffer.from("ordinary"), "enc.pck": encrypted})).rejects.toThrow("RUNTIME_XPCK_UNSUPPORTED");
  });
});
