import {createHash} from "node:crypto";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {deflateSync, inflateSync} from "node:zlib";
import {describe, expect, it} from "vitest";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {decodeRpaPickle, encodeRpaPickle, renpyCustomRpa} from "../scripts/normalization/renpy-rpa.mjs";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function buildCustomRpa(
  magic: string,
  key: bigint,
  entries: Array<{name: string; data: Buffer}>,
  swapped: boolean,
): Buffer {
  const padding = Buffer.from("Made with Ren'Py.", "ascii");
  const chunks: Buffer[] = [padding];
  let offset = 34 + padding.length;
  const rows: Array<[string, Array<[bigint, bigint, Buffer]>]> = [];
  for (const entry of entries) {
    const a = swapped ? BigInt(entry.data.length) : BigInt(offset);
    const b = swapped ? BigInt(offset) : BigInt(entry.data.length);
    rows.push([entry.name, [[a ^ key, b ^ key, Buffer.alloc(0)]]]);
    chunks.push(entry.data);
    offset += entry.data.length;
  }
  const index = deflateSync(encodeRpaPickle(rows));
  const header = Buffer.from(`${magic}${offset.toString(16).padStart(16, "0")} ${key.toString(16).padStart(8, "0")}\n`, "latin1");
  return Buffer.concat([header, ...chunks, index]);
}

describe("renpy-custom-rpa normalization plugin", () => {
  it("is registered for renpy in container phase", () => {
    expect(normalizers.some(plugin => plugin.id === "renpy-custom-rpa" && plugin.platforms.includes("renpy"))).toBe(true);
    expect(renpyCustomRpa.phase).toBe("container");
  });

  it("normalizes custom-magic disguised swapped-tuple RPA archives to standard RPA-3.0 .rpa", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-renpy-rpa-"));
    try {
      const payloadA = Buffer.from("RENPY RPC2\x01\x00\x00\x00script-a-payload", "latin1");
      const payloadB = Buffer.from("RENPY RPC2\x01\x00\x00\x00script-b-payload-longer", "latin1");
      const key = 0x42424242n;
      const customBytes = buildCustomRpa("WJZ-4.9 ", key, [
        {name: "main/ep0.rpyc", data: payloadA},
        {name: "main/ep1.rpyc", data: payloadB},
      ], true);
      const srcPath = join(work, "father.blend");
      const outDir = join(work, "out");
      await writeFile(srcPath, customBytes);

      const files = [{logicalKey: "game/father.blend", name: "game/father.blend", sizeBytes: customBytes.length, sha256: sha256(customBytes)}];
      const locators = {"game/father.blend": {path: srcPath, offset: 0, sizeBytes: customBytes.length}};

      const res = await runNormalization({platformId: "renpy", files, locators, outputRoot: outDir}, normalizers);
      expect(res.normalization?.verifiedEntries).toBe(2);
      expect(res.files.map(f => f.logicalKey)).toEqual(["game/father.rpa"]);
      const outBytes = await readFile(res.files[0].path!);
      const header = outBytes.subarray(0, 34).toString("latin1");
      expect(header.startsWith("RPA-3.0 ")).toBe(true);
      const idxOff = Number.parseInt(header.slice(8, 24), 16);
      const decoded = decodeRpaPickle(inflateSync(outBytes.subarray(idxOff))) as Map<string, Array<[bigint, bigint, Buffer]>>;
      const [offA, lenA] = decoded.get("main/ep0.rpyc")![0];
      const [offB, lenB] = decoded.get("main/ep1.rpyc")![0];
      expect(outBytes.subarray(Number(offA ^ key), Number((offA ^ key) + (lenA ^ key)))).toEqual(payloadA);
      expect(outBytes.subarray(Number(offB ^ key), Number((offB ^ key) + (lenB ^ key)))).toEqual(payloadB);

      // Re-running on normalized standard RPA-3.0 is a no-op
      const outDir2 = join(work, "out2");
      const res2 = await runNormalization({
        platformId: "renpy",
        files: res.files.map(({logicalKey, name, sizeBytes, sha256: h}) => ({logicalKey, name, sizeBytes, sha256: h})),
        locators: {"game/father.rpa": {path: res.files[0].path!, offset: 0, sizeBytes: res.files[0].sizeBytes}},
        outputRoot: outDir2,
      }, normalizers);
      expect(res2.normalization).toBeUndefined();
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("also normalizes standard RPA-3.0 .rpa files with swapped (dlen, offset) tuples in place", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-renpy-rpa-swp-"));
    try {
      const payload = Buffer.from("RENPY RPC2\x01\x00\x00\x00swapped-standard-magic-payload", "latin1");
      const key = 0x12345678n;
      const bytes = buildCustomRpa("RPA-3.0 ", key, [
        {name: "script.rpyc", data: payload},
        {name: "options.rpyc", data: Buffer.from("options-payload-bytes")},
      ], true);
      const srcPath = join(work, "patch.rpa");
      const outDir = join(work, "out");
      await writeFile(srcPath, bytes);
      const files = [{logicalKey: "game/patch.rpa", name: "game/patch.rpa", sizeBytes: bytes.length, sha256: sha256(bytes)}];
      const locators = {"game/patch.rpa": {path: srcPath, offset: 0, sizeBytes: bytes.length}};

      const res = await runNormalization({platformId: "renpy", files, locators, outputRoot: outDir}, normalizers);
      expect(res.normalization?.verifiedEntries).toBe(2);
      expect(res.files.map(f => f.logicalKey)).toEqual(["game/patch.rpa"]);
      const outBytes = await readFile(res.files[0].path!);
      const idxOff = Number.parseInt(outBytes.subarray(8, 24).toString("latin1"), 16);
      const decoded = decodeRpaPickle(inflateSync(outBytes.subarray(idxOff))) as Map<string, Array<[bigint, bigint, Buffer]>>;
      const [off0, len0] = decoded.get("script.rpyc")![0];
      expect(outBytes.subarray(Number(off0 ^ key), Number((off0 ^ key) + (len0 ^ key)))).toEqual(payload);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });
});
