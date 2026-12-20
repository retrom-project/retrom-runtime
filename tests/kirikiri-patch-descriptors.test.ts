// @vitest-environment node
import {afterEach, describe, expect, it} from "vitest";
import {createHash} from "node:crypto";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {defaultKirikiriPatchOptions, kirikiriPatchLaunches} from "../src/runtime/kirikiri-patches.js";
import {prepareRuntime} from "../src/runtime/prepare.js";
import {tinyPE} from "./kirikiri-pe-fixture.js";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})));});
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const magic = Buffer.from("5850330d0a200a1a8b6701", "hex");
const u64 = (value: number) => {const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); return b;};
const chunk = (tag: string, bytes: Uint8Array) => Buffer.concat([Buffer.from(tag), u64(bytes.length), bytes]);

function plainXp3(name = "startup.tjs", text = "System.inform('ok');", flags = 0, adlerOverride?: number): Buffer {
  const body = Buffer.from(text, "utf8");
  let a = 1, b = 0;
  for (const byte of body) {a = (a + byte) % 65521; b = (b + a) % 65521;}
  const adler = adlerOverride ?? (((b << 16) | a) >>> 0);
  const encoded = Buffer.from(name, "utf16le");
  const info = Buffer.alloc(22), segm = Buffer.alloc(28), adlr = Buffer.alloc(4);
  info.writeUInt32LE(flags); info.writeBigUInt64LE(BigInt(body.length), 4);
  info.writeBigUInt64LE(BigInt(body.length), 12); info.writeUInt16LE(encoded.length / 2, 20);
  segm.writeBigUInt64LE(19n, 4); segm.writeBigUInt64LE(BigInt(body.length), 12); segm.writeBigUInt64LE(BigInt(body.length), 20);
  adlr.writeUInt32LE(adler);
  const index = chunk("File", Buffer.concat([chunk("info", Buffer.concat([info, encoded])), chunk("segm", segm), chunk("adlr", adlr)]));
  return Buffer.concat([magic, u64(19 + body.length), body, Buffer.from([0]), u64(index.length), index]);
}

function peWithData(payload: Buffer): Buffer {
  const bytes = tinyPE();
  bytes.fill(0, 0x2400, 0x4400);
  payload.copy(bytes, 0x2600);
  return bytes;
}

async function run(members: Record<string, Buffer>) {
  const root = await mkdtemp(join(tmpdir(), "krkr-desc-")); roots.push(root);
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
  return {result, evidence};
}

describe("KiriKiri static patch descriptors", () => {
  it("emits startupXp3Path launch manifests for hex-patched KiriKiri2 ASCII and KiriKiri-Z UTF-16LE EXEs", async () => {
    const k2Exe = peWithData(Buffer.from("content-data\0data.chs\0data.exe\0", "ascii"));
    const {result, evidence} = await run({"game/data.xp3": plainXp3(), "game/data.chs": plainXp3("startup.tjs", "chs"), "game/chs.exe": k2Exe});
    expect(result.files.map(f => f.logicalKey)).toContain("game/.retrom/launches/chs.exe.json");
    const opts = defaultKirikiriPatchOptions({files: result.files, evidence, entryFile: "game/data.xp3"});
    expect(opts).toEqual({startupXp3Path: "data.chs"});
    const baseCfg = {content: {kind: "KIRIKIRI_PROJECT" as const, entryFile: "game/data.xp3"}};
    const launches = kirikiriPatchLaunches({files: result.files, evidence, configuration: {...baseCfg, cores: {kirikiri2: {options: opts}}}});
    expect(launches.items.map(i => i.id)).toEqual(["original", "game/.retrom/launches/chs.exe"]);
    expect(launches.selectedId).toBe("game/.retrom/launches/chs.exe");
    expect(launches.items[0].configuration).toEqual(baseCfg);
    const prepared = prepareRuntime({
      directory: {platformId: "kirikiri", defaultCoreId: "kirikiri2", allowedCoreIds: ["kirikiri2"]},
      files: result.files, config: launches.items[1].configuration, fingerprints: {"retrom-runtime/kirikiri2-kag": "a".repeat(64)},
    });
    expect(prepared.targetOptions.startupXp3Path).toBe("data.chs");

    const kzExe = peWithData(Buffer.concat([
      Buffer.from("content-data\0\0", "utf16le"), Buffer.from("\\\0", "utf16le"),
      Buffer.from("chs.xp3\0\0\0", "utf16le"), Buffer.from("data.exe\0", "utf16le"),
    ]));
    const kz = await run({"data.xp3": plainXp3(), "chs.xp3": plainXp3("startup.tjs", "z"), "game_chs.exe": kzExe});
    expect(defaultKirikiriPatchOptions({files: kz.result.files, evidence: kz.evidence, entryFile: "data.xp3"})).toEqual({startupXp3Path: "chs.xp3"});

    const paddedExe = peWithData(Buffer.from("content-data\0harukacn.xp3     \0Aborted\0", "ascii"));
    const padded = await run({"data.xp3": plainXp3(), "harukacn.xp3": plainXp3("startup.tjs", "cn"), "game_chs.exe": paddedExe});
    expect(defaultKirikiriPatchOptions({files: padded.result.files, evidence: padded.evidence, entryFile: "data.xp3"}))
      .toEqual({startupXp3Path: "harukacn.xp3"});
  });

  it("emits overlayArchives manifests for CialloHook INI, GalPatch DLL, and krkr_hxv4_patch DLL", async () => {
    const ini = Buffer.from("[Krkr]\nEnableKrkrPatch = 1\nKrkrPatchCount = 1\nKrkrPatchName_0 = cn_patch\n", "utf8");
    const ciallo = await run({"data.xp3": plainXp3(), "cn_patch.xp3": plainXp3("a.ks", "cn"), "game_cn.ini": ini});
    expect(defaultKirikiriPatchOptions({files: ciallo.result.files, evidence: ciallo.evidence, entryFile: "data.xp3"}))
      .toEqual({overlayArchives: ["cn_patch.xp3"]});

    const galDll = peWithData(Buffer.concat([
      Buffer.from(".?AVKrkrPatchArcStream@@\0\0"), Buffer.from(".xp3>\0", "utf16le"),
      Buffer.from("unencrypted\0", "utf16le"), Buffer.from(".xp3\0", "utf16le"),
    ]));
    const gal = await run({"data.xp3": plainXp3(), "unencrypted.xp3": plainXp3("a.ks", "cn"), "version.dll": galDll});
    expect(defaultKirikiriPatchOptions({files: gal.result.files, evidence: gal.evidence, entryFile: "data.xp3"}))
      .toEqual({overlayArchives: ["unencrypted.xp3"]});

    const hxDll = peWithData(Buffer.concat([
      Buffer.from("krkr_hxv4_patch, v0.2\0"), Buffer.from(">REDIRECT to xp3 %ls -> %ls\0", "utf16le"),
      Buffer.from("mod_chs.xp3\0mod_r18.xp3\0missing.xp3\0", "utf16le"),
    ]));
    const hx = await run({"data.xp3": plainXp3(), "mod_chs.xp3": plainXp3("a.ks", "1"), "mod_r18.xp3": plainXp3("b.ks", "2"), "mod_chs.dll": hxDll});
    expect(defaultKirikiriPatchOptions({files: hx.result.files, evidence: hx.evidence, entryFile: "data.xp3"}))
      .toEqual({overlayArchives: ["mod_chs.xp3", "mod_r18.xp3"]});
  });

  it("ignores descriptors whose target archives are still encrypted or disabled, while accepting plaintext 0x80000000 archives", async () => {
    const ini = Buffer.from("[Krkr]\nEnableKrkrPatch = 1\nKrkrPatchCount = 1\nKrkrPatchName_0 = enc\n", "utf8");
    const encrypted = await run({"data.xp3": plainXp3(), "enc.xp3": plainXp3("a.ks", "enc", 0x80000000, 0x12345678), "game_cn.ini": ini});
    expect(encrypted.result.files.some(f => f.logicalKey.includes(".retrom/launches/"))).toBe(false);
    const plainFlagged = await run({"data.xp3": plainXp3(), "enc.xp3": plainXp3("a.ks", "plain", 0x80000000), "game_cn.ini": ini});
    expect(defaultKirikiriPatchOptions({files: plainFlagged.result.files, evidence: plainFlagged.evidence, entryFile: "data.xp3"}))
      .toEqual({overlayArchives: ["enc.xp3"]});
  });
});
