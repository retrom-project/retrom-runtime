// @vitest-environment node
import {afterEach, expect, it} from "vitest";
import {mkdtemp, open, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {readEmbeddedPE, restoreVirtualBoxPE} from "../scripts/normalization/pe-containers.mjs";
import {virtualBoxExecutable, virtualBoxPackage} from "./normalization-enigma-virtualbox-fixture.js";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root, {force: true, recursive: true})));});

async function source(bytes: Buffer) {
  const root = await mkdtemp(join(tmpdir(), "pe-container-")); roots.push(root);
  const path = join(root, "source.exe"); await writeFile(path, bytes);
  return {handle: await open(path, "r"), path, size: bytes.length};
}

function image() {
  const bytes = Buffer.alloc(1024), nt = 0x80, opt = nt + 24, table = opt + 0xe0;
  bytes.write("MZ", 0); bytes.writeUInt32LE(nt, 60); bytes.writeUInt32LE(0x4550, nt);
  bytes.writeUInt16LE(0x14c, nt + 4); bytes.writeUInt16LE(1, nt + 6); bytes.writeUInt16LE(0xe0, nt + 20);
  bytes.writeUInt16LE(0x10b, opt); bytes.writeUInt32LE(0x1000, opt + 16); bytes.writeUInt32LE(0x400000, opt + 28);
  bytes.writeUInt32LE(0x1000, opt + 32); bytes.writeUInt32LE(0x200, opt + 36);
  bytes.writeUInt32LE(0x2000, opt + 56); bytes.writeUInt32LE(0x200, opt + 60); bytes.writeUInt32LE(16, opt + 92);
  bytes.write(".text", table); bytes.writeUInt32LE(0x200, table + 8); bytes.writeUInt32LE(0x1000, table + 12);
  bytes.writeUInt32LE(0x200, table + 16); bytes.writeUInt32LE(0x200, table + 20); bytes.writeUInt32LE(0x60000020, table + 36);
  bytes[512] = 0xc3; return bytes;
}

it("selects one complete, bounded native PE in the outer image's overlay", async () => {
  const inner = image(), original = Buffer.concat([image(), Buffer.alloc(97), inner]);
  const input = await source(original);
  try {
    const found = await readEmbeddedPE(input.handle, input.size);
    expect(found?.sourceOffset).toBe(1121); expect(found?.bytes).toEqual(inner);
    expect(await readFile(input.path)).toEqual(original);
  } finally {await input.handle.close();}
});

it("ignores incomplete candidates and rejects ambiguity between complete embedded images", async () => {
  const truncated = image(); truncated.writeUInt32LE(0xffffffff, 0x80 + 24 + 0xe0 + 16);
  const invalid = await source(Buffer.concat([image(), truncated]));
  try {expect(await readEmbeddedPE(invalid.handle, invalid.size)).toBeNull();} finally {await invalid.handle.close();}
  const ambiguous = await source(Buffer.concat([image(), image(), image()]));
  try {await expect(readEmbeddedPE(ambiguous.handle, ambiguous.size)).rejects.toThrow("RUNTIME_PE_CONTAINER_AMBIGUOUS");}
  finally {await ambiguous.handle.close();}
});

it.each([512, 4096])("restores a verified PE32 VirtualBox prefix with declared header size %i", async headerSize => {
  const built = virtualBoxExecutable([], virtualBoxPackage([{path: "config/a.xml", data: Buffer.from("<x/>")}]), {fullMasks: true});
  const bytes = built.bytes, nt = bytes.readUInt32LE(60), opt = nt + 24, table = opt + 0xe0;
  bytes.writeUInt32LE(0x1000, opt + 16); bytes.writeUInt32LE(0x1000, opt + 32); bytes.writeUInt32LE(headerSize, opt + 60);
  bytes.writeUInt32LE(0x60000020, table + 36);
  bytes.writeUInt32LE(0x1000, built.configRaw + 80); bytes.writeUInt32LE(32, built.configRaw + 84);
  const input = await source(bytes);
  try {
    const found = await restoreVirtualBoxPE(input.handle, input.size);
    expect(found?.bytes.length).toBe(built.configRaw);
    expect(found?.bytes.readUInt16LE(nt + 6)).toBe(1);
    expect(found?.bytes.readUInt32LE(opt + 60)).toBe(512);
    expect(found?.bytes.readUInt32LE(opt + 96 + 8)).toBe(0x1000);
    expect(found?.bytes.readUInt32LE(opt + 96 + 9 * 8)).toBe(0);
    expect(found?.bytes.subarray(512)).toEqual(bytes.subarray(512, built.configRaw));
    expect(await readFile(input.path)).toEqual(bytes);
  } finally {await input.handle.close();}
});

it("validates nested resource trees and every resource payload range", async () => {
  const inner = image(), opt = inner.readUInt32LE(60) + 24, resource = 512 + 64;
  inner.writeUInt32LE(0x1040, opt + 96 + 2 * 8); inner.writeUInt32LE(64, opt + 100 + 2 * 8);
  inner.writeUInt16LE(1, resource + 14); inner.writeUInt32LE(10, resource + 16); inner.writeUInt32LE(24, resource + 20);
  inner.writeUInt32LE(0x1080, resource + 24); inner.writeUInt32LE(8, resource + 28);
  const valid = await source(Buffer.concat([image(), inner]));
  try {expect((await readEmbeddedPE(valid.handle, valid.size))?.bytes).toEqual(inner);} finally {await valid.handle.close();}
  inner.writeUInt32LE(0x3000, resource + 24);
  const invalid = await source(Buffer.concat([image(), inner]));
  try {expect(await readEmbeddedPE(invalid.handle, invalid.size)).toBeNull();} finally {await invalid.handle.close();}
});

it("refuses VirtualBox restoration when original entry or directory points into the wrapper", async () => {
  const built = virtualBoxExecutable([], virtualBoxPackage([]), {fullMasks: true});
  const opt = built.bytes.readUInt32LE(60) + 24; built.bytes.writeUInt32LE(512, opt + 60);
  const input = await source(built.bytes);
  try {await expect(restoreVirtualBoxPE(input.handle, input.size)).rejects.toThrow("RUNTIME_PE_CONTAINER_INVALID");}
  finally {await input.handle.close();}
});
