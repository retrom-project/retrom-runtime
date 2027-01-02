// @vitest-environment node
import {afterEach, expect, it} from "vitest";
import {access, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {normalizeContent} from "../scripts/runtime-normalize-content.mjs";
import {createCxFilter} from "../scripts/kirikiri/cxdec.mjs";
import {fixture as classicFixture, profile as classicProfile} from "./kirikiri-classic-fixture.js";
import {tinyPE} from "./kirikiri-pe-fixture.js";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(path => rm(path, {recursive: true, force: true})));});
const magic = Buffer.from("5850330d0a200a1a8b6701", "hex");
function uint64(value: number) {const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(value)); return bytes;}
function chunk(tag: string, bytes: Uint8Array) {return Buffer.concat([Buffer.from(tag), uint64(bytes.length), bytes]);}
function adler32(bytes: Uint8Array) {
  let a = 1, b = 0;
  for (const byte of bytes) {a = (a + byte) % 65521; b = (b + a) % 65521;}
  return ((b << 16) | a) >>> 0;
}

interface Resource {name: string; bytes: Buffer; h?: number; flags?: number; raw?: boolean}

function ordinaryXP3(items: Resource[], crypt?: (bytes: Buffer, seed: number) => Buffer) {
  const parts: Buffer[] = [], rows: Buffer[] = []; let offset = 19;
  for (const item of items) {
    const name = Buffer.from(item.name, "utf16le"), body = Buffer.from(item.bytes);
    if (!item.raw && crypt) {crypt(body, item.h ?? adler32(item.bytes));}
    const info = Buffer.alloc(22), segment = Buffer.alloc(28), checksum = Buffer.alloc(4);
    info.writeUInt32LE(item.flags ?? (item.raw ? 0 : 0x80000000));
    info.writeBigUInt64LE(BigInt(body.length), 4); info.writeBigUInt64LE(BigInt(body.length), 12);
    info.writeUInt16LE(name.length / 2, 20);
    segment.writeBigUInt64LE(BigInt(offset), 4); segment.writeBigUInt64LE(BigInt(body.length), 12);
    segment.writeBigUInt64LE(BigInt(body.length), 20); checksum.writeUInt32LE(item.h ?? adler32(item.bytes));
    rows.push(chunk("File", Buffer.concat([chunk("info", Buffer.concat([info, name])), chunk("segm", segment), chunk("adlr", checksum)])));
    parts.push(body); offset += body.length;
  }
  const index = Buffer.concat(rows);
  return Buffer.concat([magic, uint64(offset), ...parts, Buffer.from([0]), uint64(index.length), index]);
}

function decodedResources(bytes: Buffer) {
  const index = Number(bytes.readBigUInt64LE(11)), size = Number(bytes.readBigUInt64LE(index + 1)), result = new Map<string, Buffer>();
  for (let at = index + 9; at < index + 9 + size;) {
    expect(bytes.toString("ascii", at, at + 4)).toBe("File"); const end = at + 12 + Number(bytes.readBigUInt64LE(at + 4));
    let name = "", position = 0, length = 0;
    for (let sub = at + 12; sub < end;) {
      const tag = bytes.toString("ascii", sub, sub + 4), count = Number(bytes.readBigUInt64LE(sub + 4)), start = sub + 12;
      if (tag === "info") {expect(bytes.readUInt32LE(start)).toBe(0); name = bytes.toString("utf16le", start + 22, start + count);}
      if (tag === "segm") {expect(bytes.readUInt32LE(start)).toBe(0); position = Number(bytes.readBigUInt64LE(start + 4)); length = Number(bytes.readBigUInt64LE(start + 12));}
      sub = start + count;
    }
    result.set(name, bytes.subarray(position, position + length)); at = end;
  }
  return result;
}

function resources(): Resource[] {
  return ["startup.tjs", "目录/ÄA.TXT", "scene.ks"].map((name, i) => ({name, bytes: Buffer.from(`resource-${i}:` + "中文资源".repeat(20))}));
}

async function makeRequest(entries: Array<[string, Buffer]>) {
  const root = await mkdtemp(join(tmpdir(), "kirikiri-unflagged-")); roots.push(root);
  const files = [], locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
  for (const [logicalKey, bytes] of entries) {
    const path = join(root, logicalKey.replaceAll("/", "_")); await writeFile(path, bytes);
    files.push({logicalKey, name: logicalKey, sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")});
    locators[logicalKey] = {path, offset: 0, sizeBytes: bytes.length};
  }
  return {platformId: "kirikiri", files, locators, outputRoot: join(root, "output")};
}

it("normalizes unflagged (flags=0) encrypted PE overlays and patch XP3s using an embedded native module", async () => {
  const filter = createCxFilter(classicProfile()), crypt = (bytes: Buffer, seed: number) => filter.apply(bytes, seed, 0);
  const baseItems = resources();
  const warning = {name: "$$$ This is a protected archive. $$$ notice.txt", bytes: Buffer.from("Warning notice"), flags: 0, raw: true};
  const overlayEncrypted = ["AppConfig.tjs", "system/Initialize.tjs", "scenario/first.ks"].map((name, i) =>
    ({name, bytes: Buffer.from(`overlay-script-${i}:` + "中文内容".repeat(20)), flags: 0}));
  const overlayClear = [
    {name: "cxdec.dll", bytes: classicFixture(), flags: 0, raw: true},
    {name: "startup.tjs", bytes: Buffer.from('Plugins.link("cxdec.dll");\r\nScripts.execStorage("system/Initialize.tjs");\r\n'), flags: 0, raw: true},
  ];
  const outer = tinyPE(); outer.fill(0, 0x1500, 0x1560);
  const exeBytes = Buffer.concat([outer, Buffer.alloc(77), ordinaryXP3([overlayEncrypted[0], ...overlayClear, ...overlayEncrypted.slice(1)], crypt)]);
  const patchItems = ["patch-a.txt", "patch-b.txt", "patch-c.txt"].map((name, i) =>
    ({name, bytes: Buffer.from(`unflagged-patch-${i}:` + "补丁数据".repeat(20)), flags: 0}));
  const request = await makeRequest([
    ["data.xp3", ordinaryXP3([...baseItems, warning], crypt)],
    ["launcher.exe", exeBytes],
    ["patch.xp3", ordinaryXP3(patchItems, crypt)],
  ]);
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 3, verifiedEntries: 12, metadataCorrections: 0, formatCounts: {"xp3-native": 2, "xp3-pe": 1}});
  for (const [key, expected] of [
    ["data.xp3", [...baseItems, warning]],
    ["launcher.exe", [...overlayEncrypted, ...overlayClear]],
    ["patch.xp3", patchItems],
  ] as const) {
    const contents = decodedResources(await readFile(result.files.find(file => file.logicalKey === key)!.path!));
    for (const item of expected) expect(contents.get(item.name)).toEqual(item.bytes);
  }
});

it("authenticates standalone unflagged (flags=0) encrypted XP3 archives without any 0x80000000 archive", async () => {
  const filter = createCxFilter(classicProfile()), crypt = (bytes: Buffer, seed: number) => filter.apply(bytes, seed, 0);
  const clear = [{name: "cxdec.dll", bytes: classicFixture(), flags: 0, raw: true}];
  const encrypted = resources().map(item => ({...item, flags: 0}));
  const outer = tinyPE(); outer.fill(0, 0x1500, 0x1560);
  const request = await makeRequest([["launcher.exe", Buffer.concat([outer, ordinaryXP3([...clear, ...encrypted], crypt)])]]);
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 4, metadataCorrections: 0, formatCounts: {"xp3-pe": 1}});
  const contents = decodedResources(await readFile(result.files[0].path!));
  for (const item of [...clear, ...encrypted]) expect(contents.get(item.name)).toEqual(item.bytes);
});

it("discovers a native filter module inside an otherwise plaintext PE overlay", async () => {
  const filter = createCxFilter(classicProfile()), crypt = (bytes: Buffer, seed: number) => filter.apply(bytes, seed, 0);
  const baseItems = resources();
  const clearOverlay = [
    {name: "cxdec.dll", bytes: classicFixture(), flags: 0, raw: true},
    {name: "startup.tjs", bytes: Buffer.from("Scripts.execStorage('init.tjs');"), flags: 0, raw: true},
  ];
  const outer = tinyPE(); outer.fill(0, 0x1500, 0x1560);
  const request = await makeRequest([
    ["data.xp3", ordinaryXP3(baseItems, crypt)],
    ["launcher.exe", Buffer.concat([outer, ordinaryXP3(clearOverlay)])],
  ]);
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 2, verifiedEntries: 5, metadataCorrections: 0, formatCounts: {"xp3-native": 1, "xp3-pe": 1}});
  const decodedData = decodedResources(await readFile(result.files.find(file => file.logicalKey === "data.xp3")!.path!));
  for (const item of baseItems) expect(decodedData.get(item.name)).toEqual(item.bytes);
});

it("rejects a corrupt entry inside an unflagged (flags=0) encrypted archive", async () => {
  const filter = createCxFilter(classicProfile()), crypt = (bytes: Buffer, seed: number) => filter.apply(bytes, seed, 0);
  const items = Array.from({length: 4}, (_, i) => ({name: `res-${i}.tjs`, bytes: Buffer.from(`content-${i}:` + "测试文本".repeat(20)), flags: 0}));
  const broken = {name: "corrupt.tjs", bytes: Buffer.from("corrupted payload".repeat(10)), flags: 0, h: 123456};
  const request = await makeRequest([
    ["data.xp3", ordinaryXP3([...items, broken], crypt)],
    ["plugin/cxdec.dll", classicFixture()],
  ]);
  await expect(normalizeContent(request)).rejects.toThrow(/CHECKSUM_MISMATCH/u);
  await expect(access(request.outputRoot)).rejects.toThrow();
});
