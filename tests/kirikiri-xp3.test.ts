// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import {mkdtemp, readFile, rm, writeFile, access, mkdir, readdir, open} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {deflateSync} from "node:zlib";
import {Worker} from "node:worker_threads";
import {normalizeContent} from "../scripts/runtime-normalize-content.mjs";
import {tinyPE, tinyFirstBytePE} from "./kirikiri-pe-fixture.js";
import {configuredPE} from "./kirikiri-configured-fixture.js";
import {rollingPE} from "./kirikiri-rolling-fixture.js";
import {inlineCrypt, inlinePE, inlineTlgPE, tlg5Pixel} from "./kirikiri-inline-fixture.js";
import {createCxFilter, createTinyFilter} from "../scripts/kirikiri/cxdec.mjs";
import {fixture as classicFixture, profile as classicProfile} from "./kirikiri-classic-fixture.js";
import {cxFilterFS} from "../scripts/kirikiri/normalize.mjs";
import {runNormalization, type Normalizer} from "../scripts/normalization/pipeline.mjs";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(path => rm(path, {recursive: true, force: true})));});
const magic = Buffer.from("5850330d0a200a1a8b6701", "hex");
function u64(value: number) {const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(value)); return bytes;}
function chunk(tag: string, bytes: Uint8Array) {return Buffer.concat([Buffer.from(tag), u64(bytes.length), bytes]);}
function indexFile(index: Buffer, compressed = false) {
  const header = Buffer.concat([magic, u64(19)]);
  return Buffer.concat([header, Buffer.from([compressed ? 1 : 0]),
    ...(compressed ? [u64(deflateSync(index).length), u64(index.length), deflateSync(index)] : [u64(index.length), index])]);
}
async function input(bytes: Buffer, name = "data.xp3") {
  const root = await mkdtemp(join(tmpdir(), "kirikiri-normalize-")); roots.push(root);
  const path = join(root, "mounted-source"), prefix = Buffer.from("adjacent-source-bytes");
  await writeFile(path, Buffer.concat([prefix, bytes, prefix]));
  return {platformId: "kirikiri", files: [{logicalKey: name, name, sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex")}],
  locators: {[name]: {path, offset: prefix.length, sizeBytes: bytes.length}}, outputRoot: join(root, "output")};
}
it("leaves an ordinary XP3 immutable and does not create a second package", async () => {
  const request = await input(indexFile(Buffer.alloc(0)), "data.bin");
  const original = await readFile(request.locators["data.bin"].path);
  expect((await normalizeContent(request)).files).toEqual(request.files);
  expect(await readFile(request.locators["data.bin"].path)).toEqual(original);
  await expect(access(request.outputRoot)).rejects.toThrow();
});
it("leaves an unsupported Hxv4 variant to the normal import flow when no converter matches", async () => {
  const request = await input(indexFile(chunk("Hxv4", Buffer.alloc(14))));
  const original = await readFile(request.locators["data.xp3"].path);
  expect(await normalizeContent(request)).toEqual({files: request.files});
  expect(await readFile(request.locators["data.xp3"].path)).toEqual(original);
  await expect(access(request.outputRoot)).rejects.toThrow();
});
it("does not claim an unknown XP3 index representation merely from its container signature", async () => {
  const bytes = indexFile(Buffer.alloc(0)); bytes[19] = 3;
  const request = await input(bytes);
  expect(await normalizeContent(request)).toEqual({files: request.files});
  await expect(access(request.outputRoot)).rejects.toThrow();
});
it.each(["eliF", "neko", "smil"])("rejects malformed %s name tables without returning unchanged original facts", async tag => {
  const request = await input(indexFile(chunk(tag, Buffer.alloc(5)), true));
  await expect(normalizeContent(request)).rejects.toThrow("RUNTIME_KIRIKIRI_ARCHIVE_INVALID");
  await expect(access(request.outputRoot)).rejects.toThrow();
});
it.each(["eliF", "neko", "smil"])("never downgrades known %s to unmatched after a later index error", async tag => {
  for (const index of [Buffer.from(tag), Buffer.concat([chunk(tag, Buffer.alloc(6)), Buffer.from("truncated")])]) {
    const request = await input(indexFile(index));
    await expect(normalizeContent(request)).rejects.toThrow("RUNTIME_KIRIKIRI_ARCHIVE_INVALID");
    await expect(access(request.outputRoot)).rejects.toThrow();
  }
});
it("does not follow an XP3 pointer into an adjacent member of the physical input object", async () => {
  const descriptor = Buffer.concat([u64(1000000), Buffer.alloc(10)]);
  const request = await input(indexFile(chunk("sen:", descriptor)));
  await expect(normalizeContent(request)).rejects.toThrow("RUNTIME_KIRIKIRI_ARCHIVE_INVALID");
});

function adler(bytes: Uint8Array) {
  let a = 1, b = 0;
  for (const byte of bytes) {a = (a + byte) % 65521; b = (b + a) % 65521;}
  return ((b << 16) | a) >>> 0;
}
interface Resource {name: string; bytes: Buffer; declared?: number; h?: number; flags?: number; raw?: boolean}
function protectedXP3(resources: Resource[], tag = "eliF", firstFallback?: number) {
  const parts: Buffer[] = [], rows: Buffer[] = []; let offset = 19;
  for (const resource of resources) {
    const name = resource.name.replace(/[A-Z]/gu, c => c.toLowerCase()), encoded = Buffer.from(name, "utf16le");
    const physical = Buffer.from(createHash("md5").update(encoded).digest("hex"), "utf16le");
    const h = resource.h ?? adler(resource.bytes), fold = (h ^ 0x12345678) >>> 0, key = ((fold ^ (fold >>> 8) ^ (fold >>> 16) ^ (fold >>> 24)) & 255) || 0x55;
    const body = resource.raw ? resource.bytes : Buffer.from(resource.bytes.map(byte => byte ^ key));
    if (!resource.raw && firstFallback !== undefined && body.length) body[0] ^= (fold & 255) || firstFallback;
    const info = Buffer.alloc(22), segment = Buffer.alloc(28), seed = Buffer.alloc(4), names = Buffer.alloc(6);
    info.writeUInt32LE(resource.flags ?? 0x80000000); info.writeBigUInt64LE(BigInt(resource.declared ?? body.length), 4);
    info.writeBigUInt64LE(BigInt(body.length), 12); info.writeUInt16LE(physical.length / 2, 20);
    segment.writeBigUInt64LE(BigInt(offset), 4); segment.writeBigUInt64LE(BigInt(body.length), 12); segment.writeBigUInt64LE(BigInt(body.length), 20);
    seed.writeUInt32LE(h); names.writeUInt32LE(h); names.writeUInt16LE(encoded.length / 2, 4);
    rows.push(chunk(tag, Buffer.concat([names, encoded])), chunk("File", Buffer.concat([chunk("info", Buffer.concat([info, physical])), chunk("segm", segment), chunk("adlr", seed)])));
    parts.push(body); offset += body.length;
  }
  const index = Buffer.concat(rows);
  return Buffer.concat([magic, u64(offset), ...parts, Buffer.from([0]), u64(index.length), index]);
}
function resources(): Resource[] {return ["startup.tjs", "目录/ÄA.TXT", "scene.ks"].map((name, i) => ({name, bytes: Buffer.from(`resource-${i}:` + "中文资源".repeat(20))}));}
async function withModule(bytes: Buffer, module = tinyPE()) {
  const request = await input(bytes), path = join(request.outputRoot, "..", "native-profile");
  await writeFile(path, module);
  request.files.push({logicalKey: "plugin/helper.tpm", name: "plugin/helper.tpm", sizeBytes: module.length, sha256: createHash("sha256").update(module).digest("hex")});
  request.locators["plugin/helper.tpm"] = {path, offset: 0, sizeBytes: module.length};
  return request;
}
it("authenticates XP3 filters from original modules even when a container overlays their active path", async () => {
  const items = resources(), request = await withModule(protectedXP3(items)), launcher = Buffer.from("container fixture");
  const path = join(request.outputRoot, "..", "launcher"); await writeFile(path, launcher); await mkdir(request.outputRoot);
  request.files.push({logicalKey: "launcher.exe", name: "launcher.exe", sizeBytes: launcher.length, sha256: createHash("sha256").update(launcher).digest("hex")});
  request.locators["launcher.exe"] = {path, offset: 0, sizeBytes: launcher.length};
  const replacement = Buffer.from("unsupported thin wrapper"), overlay: Normalizer = {
    id: "test-container", phase: "container", version: 1, priority: 100, platforms: ["kirikiri"], formats: ["fixture"],
    async probe() {return [{format: "fixture", claims: ["launcher.exe"], outputs: ["launcher.exe", "plugin/helper.tpm"], overrides: ["plugin/helper.tpm"]}];},
    async convert(context) {
      await mkdir(join(context.outputRoot, "plugin"));
      const files = [];
      for (const [logicalKey, bytes] of [["launcher.exe", launcher], ["plugin/helper.tpm", replacement]] as const) {
        const path = join(context.outputRoot, logicalKey); await writeFile(path, bytes);
        files.push({logicalKey, name: logicalKey, path, sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")});
      }
      return {files};
    }};
  const result = await runNormalization(request, [cxFilterFS, overlay]);
  const decoded = decodedResources(await readFile(result.files.find(file => file.logicalKey === "data.xp3")!.path!));
  for (const item of items) expect(decoded.get(item.name.replace(/[A-Z]/gu, c => c.toLowerCase()))).toEqual(item.bytes);
  expect(await readFile(result.files.find(file => file.logicalKey === "plugin/helper.tpm")!.path!)).toEqual(replacement);
});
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

function ordinaryXP3(items: Resource[], key: number | ((bytes: Buffer, seed: number) => Buffer) = 0) {
  const parts: Buffer[] = [], rows: Buffer[] = []; let offset = 19;
  for (const item of items) {
    const name = Buffer.from(item.name, "utf16le"), body = Buffer.from(item.bytes);
    if (!item.raw) {
      if (typeof key === "number") {for (let i = 0; i < body.length; i++) body[i] ^= key;}
      else {key(body, item.h ?? adler(item.bytes));}
    }
    const info = Buffer.alloc(22), segment = Buffer.alloc(28), checksum = Buffer.alloc(4);
    info.writeUInt32LE(item.flags ?? (item.raw ? 0 : 0x80000000));
    info.writeBigUInt64LE(BigInt(body.length), 4); info.writeBigUInt64LE(BigInt(body.length), 12); info.writeUInt16LE(name.length / 2, 20);
    segment.writeBigUInt64LE(BigInt(offset), 4); segment.writeBigUInt64LE(BigInt(body.length), 12); segment.writeBigUInt64LE(BigInt(body.length), 20);
    checksum.writeUInt32LE(item.h ?? adler(item.bytes));
    rows.push(chunk("File", Buffer.concat([chunk("info", Buffer.concat([info, name])), chunk("segm", segment), chunk("adlr", checksum)])));
    parts.push(body); offset += body.length;
  }
  const index = Buffer.concat(rows);
  return Buffer.concat([magic, u64(offset), ...parts, Buffer.from([0]), u64(index.length), index]);
}
it("normalizes ordinary XP3 resources using parameters from a configured native module", async () => {
  const ciphertexts = [
    "/vfs5eLb0MnGv7StqqOYkY6HfHVya2BZVk9EPTozKCEeFwwFAvvw6ebf1M3Kw7ixrkZ9dHNqYZiXjoW8u7KpoN/WzcTD+vHo5x4VDAsCOTAvJl1UU0pBeHduZZybkomA",
    "GyApLjc8RUpTWGFmb3R9gouQmZ6nrLW6w8jR1t/k7fL7AAkOFxwlKjM4QUZPVF1ia3B5foeMlZqjqHB3fgUMExohKC82PcTL0tng5+71/IOKkZifpq20u0JJUFdeZWxzegEIDxYdJA==",
    "MDk+R0xVWmNocXZ/hI2Sm6Cprre8xcrT2OHm7/T9AgsQGR4nLDU6Q0hRVl9kbXJ7gImOl5ylqrO4wcbPpayTmoGIj3Z9ZGtSWUBHTjU8IyoRGB8GDfT74unQ197FzLO6oaivlp2Ei3J5YGduVVw=",
  ].map(value => Buffer.from(value, "base64"));
  const items = ["startup.tjs", "system.tjs", "scene.ks"].map((name, j) => ({name,
    bytes: Buffer.from(Array.from({length: 96 + j * 7}, (_, i) => (i * 7 + j * 23 + 3) & 255))}));
  const vectors = new Map(items.map((item, i) => [adler(item.bytes), ciphertexts[i]]));
  const request = await withModule(ordinaryXP3(items, (bytes, seed) => {
    const expected = vectors.get(seed); if (!expected) throw new Error("missing synthetic vector");
    expected.copy(bytes); return bytes;
  }), configuredPE());
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 3, formatCounts: {"xp3-native": 1}});
  const output = decodedResources(await readFile(result.files.find(file => file.logicalKey === "data.xp3")!.path!));
  for (const item of items) expect(output.get(item.name)).toEqual(item.bytes);
});
it("normalizes XP3 resources with a module-supplied rolling table and resource seed", async () => {
  const ciphertexts = [
    "3xOvnFZ1slj6UgzK5JVrS5NqqMsgyWGDgbyVl4kiRwD6VHWxrJlh1Qtns4P8MGKsQ3MixzCKWq6Fvs7uSzxppX1OmItAiizkvpi62xk5xTwaee4Xs3F3akclN2wVUowi",
    "DSAxfRriiMyhj4yIxF2mHubw24HPyv2yi1umF6FH0+T7GFojydGj2OTVr+1mj8EPCzJmFuHEndIw33DIHPrb0sOzxDA6evfd/vaKD/SoUCIJTzE4L2Q96fRJ7zWhsq2q6O0XA1EuMg==",
    "wDy1dpIJ3lTjZz9Jk8Qba5P5xZ77O5ZAhz4b44F4+fsVki/5cLENyF4YYEgt5IJI0OKn0GL5OexnPMq6USYS7nvIIFuIIpE1YQchds29YQsLQCmJIBbVTGWt0ypPTcdA4QeCY9t+7Eo+Bl+W1B4=",
  ].map(value => Buffer.from(value, "base64"));
  const items = ["startup.tjs", "system.tjs", "scene.ks"].map((name, j) => ({name,
    bytes: Buffer.from(Array.from({length: 96 + j * 7}, (_, i) => (i * 7 + j * 23 + 3) & 255))}));
  const vectors = new Map(items.map((item, i) => [adler(item.bytes), ciphertexts[i]]));
  const request = await withModule(ordinaryXP3(items, (bytes, seed) => {
    const expected = vectors.get(seed); if (!expected) throw new Error("missing synthetic vector");
    expected.copy(bytes); return bytes;
  }), rollingPE());
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 3, formatCounts: {"xp3-native": 1}});
  const output = decodedResources(await readFile(result.files.find(file => file.logicalKey === "data.xp3")!.path!));
  for (const item of items) expect(output.get(item.name)).toEqual(item.bytes);
});
it("normalizes an inline XP3 reader only after independent complete resource checksums", async () => {
  const items = resources(), request = await withModule(ordinaryXP3(items, inlineCrypt), inlinePE());
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 3});
  const output = decodedResources(await readFile(result.files.find(file => file.logicalKey === "data.xp3")!.path!));
  for (const item of items) expect(output.get(item.name)).toEqual(item.bytes);
});
it("canonicalizes a module-specified TLG representation only after decoded source checksums pass", async () => {
  const items = [...resources(), {name: "pixel.tlg", bytes: tlg5Pixel(true)}];
  const request = await withModule(ordinaryXP3(items, inlineCrypt), inlineTlgPE());
  const result = await normalizeContent(request);
  const output = decodedResources(await readFile(result.files.find(file => file.logicalKey === "data.xp3")!.path!));
  expect(output.get("pixel.tlg")).toEqual(tlg5Pixel());
  expect(result.normalization).toMatchObject({verifiedEntries: 4, metadataCorrections: 0});
  const audit = (await readdir(request.outputRoot)).find(name => name.startsWith(".audit-"))!;
  const rows = (await readFile(join(request.outputRoot, audit, "entries.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  expect(rows.find(row => row.logicalName === "pixel.tlg")).toMatchObject({sourceIntegrityVerified: true,
    decodedSourceSha256: createHash("sha256").update(tlg5Pixel(true)).digest("hex"),
    outputSha256: createHash("sha256").update(tlg5Pixel()).digest("hex")});
  const bad = await withModule(ordinaryXP3([...Array.from({length: 8}, (_, i) => ({name: `${i}.dat`, bytes: Buffer.alloc(64, i + 32)})),
    {name: "pixel.tlg", bytes: tlg5Pixel(true), h: 123}], inlineCrypt), inlineTlgPE());
  await expect(normalizeContent(bad)).rejects.toThrow(/CHECKSUM_MISMATCH/u);
  await expect(access(bad.outputRoot)).rejects.toThrow();
});
it("rejects a corrupt resource after authenticating an inline reader", async () => {
  const items = [...Array.from({length: 8}, (_, i) => ({name: `valid-${i}.dat`, bytes: Buffer.alloc(256 + i, i + 32)})),
    {name: "broken.dat", bytes: Buffer.alloc(64, 0x31), h: 123}];
  const request = await withModule(ordinaryXP3(items, inlineCrypt), inlinePE());
  await expect(normalizeContent(request)).rejects.toThrow(/CHECKSUM_MISMATCH/u);
});
it("preserves an opaque zero-seed archive when the authenticated reader is an identity for that seed", async () => {
  const request = await withModule(ordinaryXP3(resources(), inlineCrypt), inlinePE());
  const clear = ordinaryXP3([0x71, 0x93].map((byte, i) => ({name: `opaque-${i}.dat`, bytes: Buffer.alloc(64, byte), flags: 0, h: 0, raw: true})));
  const path = join(request.outputRoot, "..", "clear-patch"); await writeFile(path, clear);
  const file = {logicalKey: "overlay.xp3", name: "overlay.xp3", sizeBytes: clear.length, sha256: createHash("sha256").update(clear).digest("hex")};
  request.files.push(file); request.locators[file.logicalKey] = {path, offset: 0, sizeBytes: clear.length};
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 3, metadataCorrections: 0});
  expect(result.files.find(item => item.logicalKey === file.logicalKey)).toEqual(file);
});
it.each([0x13, 0x8f, 0xe1])("recovers an ordinary XP3 fixed XOR from independent checksums, key=%s", async key => {
  const items = [...resources(), {name: "ReadMe.txt", bytes: Buffer.from("plain warning"), raw: true}];
  const request = await input(ordinaryXP3(items, key), "resources.pack");
  const original = await readFile(request.locators["resources.pack"].path);
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 4, formatCounts: {"xp3-fixed-xor": 1}});
  const decoded = decodedResources(await readFile(result.files[0].path!));
  for (const item of items) expect(decoded.get(item.name)).toEqual(item.bytes);
  expect(await readFile(request.locators["resources.pack"].path)).toEqual(original);
});
it.each([0, 0xa7])("recovers a checksum-seeded XOR across ordinary archives and a PE overlay: %s", async mask => {
  const crypt = (bytes: Buffer, seed: number) => {
    const key = (seed & 0xff) ^ mask;
    for (let i = 0; i < bytes.length; i++) bytes[i] ^= key;
    return bytes;
  };
  const items = resources(), request = await input(ordinaryXP3(items, crypt));
  const extra = [{name: "Patch\\Boot.tjs", bytes: Buffer.from("patched resource".repeat(12))}];
  const executable = Buffer.concat([tinyPE(), ordinaryXP3(extra, crypt)]), path = join(request.outputRoot, "..", "embedded-source");
  await writeFile(path, executable);
  request.files.push({logicalKey: "launcher.exe", name: "launcher.exe", sizeBytes: executable.length,
    sha256: createHash("sha256").update(executable).digest("hex")});
  request.locators["launcher.exe"] = {path, offset: 0, sizeBytes: executable.length};
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 2, verifiedEntries: 4, formatCounts: {"xp3-native": 1, "xp3-pe": 1}});
  for (const [file, expected] of [["data.xp3", items], ["launcher.exe", extra]] as const) {
    const output = decodedResources(await readFile(result.files.find(value => value.logicalKey === file)!.path!));
    for (const item of expected) expect(output.get(item.name.replaceAll("\\", "/"))).toEqual(item.bytes);
  }
});
it("skips plaintext zero-seed patch archives as identity under mask-0 checksum-seeded XOR", async () => {
  const crypt = (bytes: Buffer, seed: number) => {
    const key = seed & 0xff;
    for (let i = 0; i < bytes.length; i++) bytes[i] ^= key;
    return bytes;
  };
  const items = resources(), request = await input(ordinaryXP3(items, crypt));
  const plainPatch = ordinaryXP3([
    {name: "movie.bin", bytes: Buffer.from([0x00, 0x00, 0x01, 0xba, ...Array(60).fill(0xaa)]), flags: 0, h: 0},
    {name: "extra.bin", bytes: Buffer.from([0xde, 0xad, 0xbe, 0xef, ...Array(60).fill(0x55)]), flags: 0, h: 0},
  ]);
  const patchPath = join(request.outputRoot, "..", "plain-patch"); await writeFile(patchPath, plainPatch);
  const patchFile = {logicalKey: "patch.xp3", name: "patch.xp3", sizeBytes: plainPatch.length,
    sha256: createHash("sha256").update(plainPatch).digest("hex")};
  request.files.push(patchFile); request.locators["patch.xp3"] = {path: patchPath, offset: 0, sizeBytes: plainPatch.length};
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 3, formatCounts: {"xp3-native": 1}});
  expect(result.files.find(file => file.logicalKey === "patch.xp3")).toEqual(patchFile);
});
it("preserves plaintext zero-seed ordinary patches beside protected CxFilterFS archives and audits 0-byte zero-adler stubs", async () => {
  const items = [...resources(), {name: "pkeycheck.tjs", bytes: Buffer.alloc(0), h: 0}];
  const request = await withModule(protectedXP3(items, "hnfn"));
  const plainPatch = ordinaryXP3([
    {name: "a.bin", bytes: Buffer.from("patch-resource-a".repeat(4)), flags: 0, h: 0},
    {name: "b.bin", bytes: Buffer.from("patch-resource-b".repeat(4)), flags: 0, h: 0},
  ]);
  const patchPath = join(request.outputRoot, "..", "hnfn-plain-patch"); await writeFile(patchPath, plainPatch);
  const patchFile = {logicalKey: "patch.xp3", name: "patch.xp3", sizeBytes: plainPatch.length,
    sha256: createHash("sha256").update(plainPatch).digest("hex")};
  request.files.push(patchFile); request.locators["patch.xp3"] = {path: patchPath, offset: 0, sizeBytes: plainPatch.length};
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 3, metadataCorrections: 1});
  expect(result.normalization!.details[0]).toMatchObject({code: "EMPTY_RESOURCE_ZERO_CHECKSUM", member: "pkeycheck.tjs", outputChecksum: 1});
  expect(result.files.find(file => file.logicalKey === "patch.xp3")).toEqual(patchFile);
});
it("rejects a later corrupt resource after a checksum-seeded XOR profile is authenticated", async () => {
  const items = Array.from({length: 8}, (_, i) => ({name: `valid-${i}.tjs`, bytes: Buffer.from(`item-${i}:` + "text".repeat(40 + i))}));
  const broken = {name: "broken.tjs", bytes: Buffer.from("corrupt".repeat(40)), h: 123};
  const crypt = (bytes: Buffer, seed: number) => {for (let i = 0; i < bytes.length; i++) bytes[i] ^= (seed & 255) ^ 0xa7;return bytes;};
  const request = await input(ordinaryXP3([...items, broken], crypt));
  await expect(normalizeContent(request)).rejects.toThrow("CHECKSUM_MISMATCH");
  await expect(access(request.outputRoot)).rejects.toThrow();
});
it("keeps already readable protected XP3 bytes unchanged", async () => {
  const request = await input(ordinaryXP3(resources()));
  expect(await normalizeContent(request)).toEqual({files: request.files});
});
it("does not infer protection from short clear resources merely because a native filter is present", async () => {
  const items = resources().map((item, index) => ({...item, bytes: Buffer.from(`clear-${index}`)}));
  const request = await withModule(ordinaryXP3(items));
  expect(await normalizeContent(request)).toEqual({files: request.files});
});
it("keeps short members from exhausting the independent XOR sample budget", async () => {
  const short = Array.from({length: 8}, (_, index) => ({name: `short-${index}.dat`, bytes: Buffer.from(`tiny-${index}`)}));
  const items = [...short, ...resources()], request = await input(ordinaryXP3(items, 0x93));
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 11});
  const output = decodedResources(await readFile(result.files[0].path!));
  for (const item of items) expect(output.get(item.name)).toEqual(item.bytes);
});
it("does not infer a fixed XOR from one resource or repeated checksums", async () => {
  for (const items of [resources().slice(0, 1), resources().map(item => ({...item, bytes: resources()[0].bytes}))]) {
    const request = await input(ordinaryXP3(items, 0x93));
    expect(await normalizeContent(request)).toEqual({files: request.files});
  }
});
it("rejects a corrupt member after a fixed XOR is authenticated by other resources", async () => {
  const items = [...resources(), {name: "broken.dat", bytes: Buffer.alloc(27, 0x31), h: 123}];
  const request = await input(ordinaryXP3(items, 0x93));
  await expect(normalizeContent(request)).rejects.toThrow(/CHECKSUM_MISMATCH/u);
});
it("unwraps an XP3 after PE sections and verifies logical offsets without executing the PE", async () => {
  const items = resources().map(item => ({...item, raw: true}));
  const pe = tinyPE(), embedded = ordinaryXP3(items), request = await input(Buffer.concat([pe, Buffer.alloc(347), embedded]), "launcher.exe");
  const original = await readFile(request.locators["launcher.exe"].path), result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({formatCounts: {"xp3-pe": 1}, verifiedEntries: 3});
  const output = decodedResources(await readFile(result.files[0].path!));
  for (const item of items) expect(output.get(item.name)).toEqual(item.bytes);
  expect(await readFile(request.locators["launcher.exe"].path)).toEqual(original);
});
it("unwraps a PE-embedded XP3 whose header uses a negative overlay continuation offset", async () => {
  const items = resources().map(item => ({...item, raw: true})), embedded = ordinaryXP3(items);
  const continuation = Buffer.concat([Buffer.from([0x80]), u64(0), u64(Number(embedded.readBigUInt64LE(11))), magic, Buffer.alloc(4)]);
  const patched = Buffer.from(embedded); patched.writeBigInt64LE(-BigInt(continuation.length), 11);
  const result = await normalizeContent(await input(Buffer.concat([tinyPE(), continuation, patched]), "data.xp3"));
  expect(result.normalization).toMatchObject({formatCounts: {"xp3-pe": 1}, verifiedEntries: 3});
  const output = decodedResources(await readFile(result.files[0].path!));
  for (const item of items) expect(output.get(item.name)).toEqual(item.bytes);
});
it("normalizes Windows separators in a PE overlay while preserving resource bytes and case", async () => {
  const items = ["startup.tjs", "System\\Main.tjs", "pic\\A.png"].map((name, index) =>
    ({name, bytes: Buffer.from(`resource-${index}`), raw: true}));
  const request = await input(Buffer.concat([tinyPE(), Buffer.alloc(123), ordinaryXP3(items)]), "launcher.exe");
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({formatCounts: {"xp3-pe": 1}, verifiedEntries: 3});
  const output = decodedResources(await readFile(result.files[0].path!));
  for (const item of items) expect(output.get(item.name.replaceAll("\\", "/"))).toEqual(item.bytes);
});
it.each([
  ["parent traversal", ["system\\..\\startup.tjs"]],
  ["absolute path", ["\\absolute.tjs"]],
  ["drive path", ["C:\\startup.tjs"]],
  ["separator collision", ["System\\Main.tjs", "System/Main.tjs"]],
  ["case-insensitive separator collision", ["System\\Main.tjs", "system/main.tjs"]],
])("rejects unsafe or ambiguous PE overlay names after separator normalization: %s", async (_label, names) => {
  const items = names.map(name => ({name, bytes: Buffer.from("content"), raw: true}));
  const request = await input(Buffer.concat([tinyPE(), ordinaryXP3(items)]), "launcher.exe");
  await expect(normalizeContent(request)).rejects.toThrow("RUNTIME_KIRIKIRI_ARCHIVE_UNSUPPORTED");
  await expect(access(request.outputRoot)).rejects.toThrow();
});
it("does not interpret an XP3 marker inside PE sections or beyond its logical source slice", async () => {
  const pe = tinyPE(); ordinaryXP3(resources()).copy(pe, 0x3000);
  for (const bytes of [pe, Buffer.concat([Buffer.from("MZ"), Buffer.alloc(90), ordinaryXP3(resources())])]) {
    const request = await input(bytes, "launcher.exe");
    expect(await normalizeContent(request)).toEqual({files: request.files});
  }
});
it("authenticates ordinary native filters and uses an embedded module to recover a seed-only PE overlay", async () => {
  const filter = createTinyFilter({xorConstant: 0x12345678, zeroFallback: 0x55}), crypt = (bytes: Buffer, seed: number) => filter.apply(bytes, seed);
  const source = resources(), request = await input(ordinaryXP3(source, crypt));
  const patched = resources().map(item => ({...item, bytes: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(item.name + ": 中文", "utf16le")]), h: 0, flags: 0}));
  const clear = [{name: "bootstrap.tjs", bytes: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("var sample = 1;", "utf16le")]), h: 0, flags: 0, raw: true},
    {name: "native/filter.dll", bytes: tinyPE(), h: 0, flags: 0, raw: true}];
  const outer = tinyPE(); outer.fill(0, 0x1500, 0x1560);
  const executable = Buffer.concat([outer, Buffer.alloc(91), ordinaryXP3([...patched, ...clear], crypt)]), path = join(request.outputRoot, "..", "executable");
  await writeFile(path, executable);
  request.files.push({logicalKey: "launcher.exe", name: "launcher.exe", sizeBytes: executable.length, sha256: createHash("sha256").update(executable).digest("hex")});
  request.locators["launcher.exe"] = {path, offset: 0, sizeBytes: executable.length};
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 2, verifiedEntries: 3, metadataCorrections: 5, formatCounts: {"xp3-native": 1, "xp3-pe": 1}});
  for (const [name, expected] of [["data.xp3", source], ["launcher.exe", [...patched, ...clear]]] as const) {
    const output = result.files.find(file => file.logicalKey === name)!;
    const contents = decodedResources(await readFile(output.path!));
    for (const item of expected) expect(contents.get(item.name)).toEqual(item.bytes);
  }
  expect(await readFile(path)).toEqual(executable);
});
it("normalizes a neko name table using statically recovered dual Tiny keys", async () => {
  const items = resources(), request = await withModule(protectedXP3(items, "neko", 0x69), tinyFirstBytePE());
  const original = await readFile(request.locators["data.xp3"].path), result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 3, formatCounts: {"cxfilterfs-neko": 1}});
  const decoded = decodedResources(await readFile(result.files.find(file => file.logicalKey === "data.xp3")!.path!));
  for (const item of items) expect(decoded.get(item.name.replace(/[A-Z]/gu, c => c.toLowerCase()))).toEqual(item.bytes);
  expect(await readFile(request.locators["data.xp3"].path)).toEqual(original);
});
it("normalizes a smil name table using statically recovered dual Tiny keys", async () => {
  const items = resources(), request = await withModule(protectedXP3(items, "smil", 0x69), tinyFirstBytePE());
  const original = await readFile(request.locators["data.xp3"].path), result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 3, formatCounts: {"cxfilterfs-smil": 1}});
  const decoded = decodedResources(await readFile(result.files.find(file => file.logicalKey === "data.xp3")!.path!));
  for (const item of items) expect(decoded.get(item.name.replace(/[A-Z]/gu, c => c.toLowerCase()))).toEqual(item.bytes);
  expect(await readFile(request.locators["data.xp3"].path)).toEqual(original);
});
it("keeps first-byte candidates distinct even when their bulk keys collide", async () => {
  const items = resources(); items[2].bytes = Buffer.alloc(131073, 0x97);
  const request = await withModule(protectedXP3(items, "neko", 0x69), tinyFirstBytePE());
  // Equal fold and low byte: one behavior, so accepting both must not become ambiguous.
  // Equal fold but a different low byte: a distinct first key that must fail checksum.
  const modules = [tinyFirstBytePE(0x13355678), tinyFirstBytePE(0x12345779), tinyPE()];
  for (const [i, module] of modules.entries()) {
    const logicalKey = `plugin/candidate-${i}.dll`, path = join(request.outputRoot, "..", `module-${i}`);
    await writeFile(path, module);
    request.files.push({logicalKey, name: logicalKey, sizeBytes: module.length, sha256: createHash("sha256").update(module).digest("hex")});
    request.locators[logicalKey] = {path, offset: 0, sizeBytes: module.length};
  }
  const result = await normalizeContent(request), output = result.files.find(file => file.logicalKey === "data.xp3")!;
  const decoded = decodedResources(await readFile(output.path!));
  expect(decoded.get("scene.ks")).toEqual(items[2].bytes);
  expect(result.normalization).toMatchObject({verifiedEntries: 3, metadataCorrections: 0});
});
it("rejects a wrong first-byte key even when every bulk key is correct", async () => {
  const request = await withModule(protectedXP3(resources(), "neko", 0x69), tinyFirstBytePE(0x12345779));
  await expect(normalizeContent(request)).rejects.toThrow("RUNTIME_KIRIKIRI_FILTER_UNAVAILABLE");
  await expect(access(request.outputRoot)).rejects.toThrow();
});
it("discovers the native-data filter and publishes complete ordinary resources while retaining the mounted source", async () => {
  const items = resources(), request = await withModule(protectedXP3(items));
  const source = await readFile(request.locators["data.xp3"].path), result = await normalizeContent(request);
  const output = result.files.find(file => file.logicalKey === "data.xp3")!;
  expect(output.path).toBe(join(request.outputRoot, "data.xp3"));
  const bytes = await readFile(output.path!), decoded = decodedResources(bytes);
  expect(decoded.size).toBe(items.length);
  for (const item of items) {expect(decoded.get(item.name.replace(/[A-Z]/gu, c => c.toLowerCase()))).toEqual(item.bytes);}
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(output.sha256);
  expect(result.files[1]).toEqual(request.files[1]);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 3, metadataCorrections: 0});
  expect(await readFile(request.locators["data.xp3"].path)).toEqual(source);
});
it("inspects the bounded PE image of a large installer without dropping its unchanged content", async () => {
  const request = await withModule(protectedXP3(resources()));
  const module = tinyPE(); module.fill(0, 0x1500, 0x1560);
  const path = join(request.outputRoot, "..", "installer"), sizeBytes = 65 * 1024 * 1024;
  const handle = await open(path, "wx");
  try {await handle.write(module); await handle.truncate(sizeBytes);} finally {await handle.close();}
  const sha256 = createHash("sha256").update(await readFile(path)).digest("hex"), logicalKey = "installer.exe";
  request.files.push({logicalKey, name: logicalKey, sizeBytes, sha256}); request.locators[logicalKey] = {path, offset: 0, sizeBytes};
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 3});
  expect(result.files.find(file => file.logicalKey === logicalKey)).toEqual(request.files[2]);
});
it("canonicalizes only a terminal info length authenticated by the full resource checksum", async () => {
  const malformed = (bytes: Buffer) => {
    const index = Number(bytes.readBigUInt64LE(11)), rows: Buffer[] = [];
    for (let at = index + 9; at < bytes.length;) {
      const end = at + 12 + Number(bytes.readBigUInt64LE(at + 4)), fields: Buffer[] = [];
      for (let p = at + 12; p < end;) {
        const n = 12 + Number(bytes.readBigUInt64LE(p + 4)); fields.push(Buffer.from(bytes.subarray(p, p + n))); p += n;
      }
      const info = fields.shift()!; info.writeBigUInt64LE(88n, 4);
      rows.push(chunk("File", Buffer.concat([...fields, info]))); at = end;
    }
    const rawIndex = Buffer.concat(rows);
    return Buffer.concat([bytes.subarray(0, index), Buffer.from([0]), u64(rawIndex.length), rawIndex]);
  };
  const items = resources().map(item => ({...item, raw: true})), source = malformed(ordinaryXP3(items));
  const request = await input(source), result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 1, metadataCorrections: 3});
  expect(result.normalization!.details.map(row => row.code)).toEqual(Array(3).fill("INFO_CHUNK_SIZE"));
  const decoded = decodedResources(await readFile(result.files[0].path!));
  for (const item of items) expect(decoded.get(item.name)).toEqual(item.bytes);
  const corrupt = Buffer.from(source); corrupt[19] ^= 1;
  const bad = await input(corrupt);
  await expect(normalizeContent(bad)).rejects.toThrow(/CHECKSUM_MISMATCH/u);
  // A seed-only native patch has no resource checksum to authenticate an index correction.
  const filter = createTinyFilter({xorConstant: 0x12345678, zeroFallback: 0x55});
  const crypt = (bytes: Buffer, seed: number) => filter.apply(bytes, seed);
  const unchecked = await withModule(ordinaryXP3(resources(), crypt));
  const patch = malformed(ordinaryXP3(resources().map(item => ({...item, bytes: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(item.name + ": 中文", "utf16le")]), flags: 0, h: 0})), crypt));
  const path = join(unchecked.outputRoot, "..", "unchecked-patch"); await writeFile(path, patch);
  unchecked.files.push({logicalKey: "patch.xp3", name: "patch.xp3", sizeBytes: patch.length, sha256: createHash("sha256").update(patch).digest("hex")});
  unchecked.locators["patch.xp3"] = {path, offset: 0, sizeBytes: patch.length};
  await expect(normalizeContent(unchecked)).rejects.toThrow(/CHECKSUM_MISMATCH/u);
});
it("rejects truncated real resources and checksum failures, and removes all partial outputs", async () => {
  for (const corrupt of [{...resources()[0], declared: 1024, flags: 0}, {...resources()[0], h: 123456}]) {
    const request = await withModule(protectedXP3([...resources(), {...corrupt, name: "bad.tjs"}]));
    await expect(normalizeContent(request)).rejects.toThrow(/RUNTIME_KIRIKIRI_(?:ARCHIVE_INVALID|FILTER_UNAVAILABLE|CHECKSUM_MISMATCH)/u);
    await expect(access(request.outputRoot)).rejects.toThrow();
    await expect(access(request.locators["data.xp3"].path)).resolves.toBeUndefined();
  }
});
it("limits native short-stream correction to independently identified protector warning metadata", async () => {
  const warning = {name: "$$$ this is a protected archive. $$$ warning.txt", bytes: Buffer.from("Warning: Extracting this archive is a synthetic metadata sentinel."),
    declared: 910, flags: 0, h: 1754764004, raw: true};
  const request = await withModule(protectedXP3([...resources(), warning])), result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({verifiedEntries: 3, metadataCorrections: 1});
  expect(result.normalization!.details[0]).toMatchObject({code: "FORMAT_WARNING_SHORT_STREAM", member: warning.name});
  const audit = (await readdir(request.outputRoot)).find(name => name.startsWith(".audit-"))!;
  expect((await readFile(join(request.outputRoot, audit, "entries.jsonl"), "utf8"))).toContain('"sourceIntegrityVerified":false');
});
it("audits a uniform seed-only patch and still rejects checksum errors in mixed-seed archives", async () => {
  const patch = resources().slice(0, 2).map((item, i) => ({...item, name: `patch-${i}.tjs`, h: 123456}));
  const request = await withModule(protectedXP3(resources(), "Yuzu"));
  const bytes = protectedXP3(patch, "Yuzu"), path = join(request.outputRoot, "..", "patch-source"); await writeFile(path, bytes);
  request.files.push({logicalKey: "patch.xp3", name: "patch.xp3", sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")});
  request.locators["patch.xp3"] = {path, offset: 0, sizeBytes: bytes.length};
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 2, verifiedEntries: 3, metadataCorrections: 2});
  expect(result.normalization!.details.map(row => row.code)).toEqual(["REUSED_FILTER_SEED", "REUSED_FILTER_SEED"]);
  const output = await readFile(result.files.find(file => file.logicalKey === "patch.xp3")!.path!);
  expect([...decodedResources(output).values()]).toEqual(patch.map(item => item.bytes));
  const mixed = await withModule(protectedXP3([...resources(), ...patch], "Yuzu"));
  await expect(normalizeContent(mixed)).rejects.toThrow("RUNTIME_KIRIKIRI_CHECKSUM_MISMATCH");
  await expect(access(mixed.outputRoot)).rejects.toThrow();
});
it("audits a uniform seed-only CxFilterFS patch under a verified classic CxDec filter", async () => {
  const filter = createCxFilter(classicProfile()), encode = (items: Resource[]) => protectedXP3(items.map(item => {
    const h = item.h ?? adler(item.bytes), body = Buffer.from(item.bytes); filter.apply(body, h, 0);
    return {...item, h, bytes: body, raw: true};
  }), "hnfn");
  const base = resources(), patch = base.slice(0, 2).map((item, i) => ({...item, name: `patch-${i}.tjs`, h: 0}));
  const request = await withModule(encode(base), classicFixture()), bytes = encode(patch);
  const path = join(request.outputRoot, "..", "classic-patch"); await writeFile(path, bytes);
  request.files.push({logicalKey: "patch.xp3", name: "patch.xp3", sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")});
  request.locators["patch.xp3"] = {path, offset: 0, sizeBytes: bytes.length};
  const result = await normalizeContent(request);
  expect(result.normalization).toMatchObject({archiveCount: 2, verifiedEntries: 3, metadataCorrections: 2});
  expect([...decodedResources(await readFile(result.files.find(file => file.logicalKey === "patch.xp3")!.path!)).values()]).toEqual(patch.map(item => item.bytes));
});
it("converts every protected archive group while preserving ordinary archives, patch paths and deterministic content", async () => {
  const items = resources(), request = await withModule(protectedXP3(items));
  const patch = [{name: "scene.ks", bytes: Buffer.from("汉化补丁覆盖内容".repeat(20))}, ...items.slice(0, 2)];
  const append = async (name: string, bytes: Buffer) => {
    const path = join(request.outputRoot, "..", `source-${request.files.length}`); await writeFile(path, bytes);
    const file = {logicalKey: name, name, sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")};
    request.files.push(file); request.locators[name] = {path, offset: 0, sizeBytes: bytes.length}; return file;
  };
  const ordinary = await append("unmodified.xp3", indexFile(Buffer.alloc(0)));
  await append("patch/patch2.xp3", protectedXP3(patch, "Yuzu"));
  const unsupported = await append("optional.xp3", indexFile(chunk("Hxv4", Buffer.alloc(14))));
  const before = await Promise.all(request.files.map(file => readFile(request.locators[file.logicalKey].path)));
  const first = await normalizeContent(request);
  expect(first.normalization).toMatchObject({archiveCount: 2, verifiedEntries: 6, formatCounts: {"cxfilterfs-elif": 1, "cxfilterfs-yuzu": 1},
    plugins: [{id: "kirikiri-cxfilterfs", version: 1, formats: ["cxfilterfs-elif", "cxfilterfs-yuzu"],
      validation: {outputFilesVerified: 2, resourceEntriesVerified: 6}}]});
  expect(first.files.find(file => file.logicalKey === ordinary.logicalKey)).toEqual(ordinary);
  expect(first.files.find(file => file.logicalKey === unsupported.logicalKey)).toEqual(unsupported);
  const data = decodedResources(await readFile(first.files.find(file => file.logicalKey === "data.xp3")!.path!));
  const override = decodedResources(await readFile(first.files.find(file => file.logicalKey === "patch/patch2.xp3")!.path!));
  expect(data.get("scene.ks")).toEqual(items[2].bytes); expect(override.get("scene.ks")).toEqual(patch[0].bytes);
  const second = await normalizeContent({...request, outputRoot: `${request.outputRoot}-second`});
  const facts = (result: typeof first) => result.files.map(({logicalKey, sizeBytes, sha256}) => ({logicalKey, sizeBytes, sha256}));
  expect(facts(second)).toEqual(facts(first)); expect(second.normalization).toEqual(first.normalization);
  expect(await Promise.all(request.files.map(file => readFile(request.locators[file.logicalKey].path)))).toEqual(before);
});
it("cancels its worker and cleans only its own staging directory", async () => {
  const request = await withModule(protectedXP3(resources())), controller = new AbortController();
  const siblings = await readdir(join(request.outputRoot, ".."));
  const source = await readFile(request.locators["data.xp3"].path);
  const result = normalizeContent(request, controller.signal); controller.abort(new Error("TEST_CANCELLED"));
  await expect(result).rejects.toThrow("TEST_CANCELLED");
  await expect(access(request.outputRoot)).rejects.toThrow();
  expect(await readdir(join(request.outputRoot, ".."))).toEqual(siblings);
  expect(await readFile(request.locators["data.xp3"].path)).toEqual(source);
  await mkdir(request.outputRoot); await writeFile(join(request.outputRoot, "existing"), "untouched");
  await expect(normalizeContent(request)).rejects.toThrow();
  expect(await readFile(join(request.outputRoot, "existing"), "utf8")).toBe("untouched");
});
it("reclaims completed output when cancellation arrives during worker termination", async () => {
  const request = await withModule(protectedXP3(resources())), controller = new AbortController();
  const siblings = await readdir(join(request.outputRoot, ".."));
  const source = await readFile(request.locators["data.xp3"].path), terminate = Worker.prototype.terminate;
  const termination = vi.spyOn(Worker.prototype, "terminate").mockImplementation(function (this: Worker) {
    controller.abort(new Error("LATE_CANCELLED"));
    return terminate.call(this);
  });
  try {
    await expect(normalizeContent(request, controller.signal)).rejects.toThrow("LATE_CANCELLED");
    await expect(access(request.outputRoot)).rejects.toThrow();
    expect(await readdir(join(request.outputRoot, ".."))).toEqual(siblings);
    expect(await readFile(request.locators["data.xp3"].path)).toEqual(source);
  } finally {termination.mockRestore();}
});
