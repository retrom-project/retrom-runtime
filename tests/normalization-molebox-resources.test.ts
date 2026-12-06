// @vitest-environment node
import {afterEach, expect, it} from "vitest";
import {mkdtemp, open, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {inspectMoleboxResources, moleboxResource, inspectMolebox} from "../scripts/normalization/molebox-vfs.mjs";
import {fixture} from "./normalization-molebox-fixture.js";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})));});
it("extracts validated data while reporting native loader hooks as unsupported", async () => {
  const built = fixture({injected: true}), root = await mkdtemp(join(tmpdir(), "molebox-data-")); roots.push(root);
  const path = join(root, "source.exe"); await writeFile(path, built.bytes); const handle = await open(path, "r");
  try {
    await expect(inspectMolebox(handle, built.bytes.length)).rejects.toThrow("RUNTIME_MOLEBOX_INJECTION_UNSUPPORTED");
    const extracted = await inspectMoleboxResources(handle, built.bytes.length);
    expect(extracted?.nativeHooks.supported).toBe(false);
    expect(extracted?.nativeHooks.loader.field20).toBe(7);
    for (const row of extracted!.rows) {
      const chunks: Uint8Array[] = []; for await (const part of moleboxResource(handle, built.bytes.length, row)) chunks.push(part);
      expect(Buffer.concat(chunks)).toEqual(built.resources.find(resource => "resources/" + resource.name === row.name)?.bytes);
    }
    expect(await readFile(path)).toEqual(built.bytes);
  } finally {await handle.close();}
});
it("keeps CRC and safe path validation mandatory for data extraction", async () => {
  const built = fixture({invalidName: true, injected: true}), root = await mkdtemp(join(tmpdir(), "molebox-data-")); roots.push(root);
  const path = join(root, "source.exe"); await writeFile(path, built.bytes); const handle = await open(path, "r");
  try {await expect(inspectMoleboxResources(handle, built.bytes.length)).rejects.toThrow("RUNTIME_MOLEBOX_PATH_INVALID");}
  finally {await handle.close();}
});
it("preserves conditional physical fallback as a fact while extracting embedded data", async () => {
  const built = fixture({resources: [{name: "patch.int", flags: 0x20, bytes: Buffer.from("Chinese resource")}]});
  const root = await mkdtemp(join(tmpdir(), "molebox-data-")); roots.push(root);
  const path = join(root, "source.exe"); await writeFile(path, built.bytes); const handle = await open(path, "r");
  try {
    await expect(inspectMolebox(handle, built.bytes.length)).rejects.toThrow("RUNTIME_MOLEBOX_UNSUPPORTED");
    const extracted = await inspectMoleboxResources(handle, built.bytes.length);
    expect(extracted?.rows[0].physicalFallback).toBe(0x20);
  } finally {await handle.close();}
});
