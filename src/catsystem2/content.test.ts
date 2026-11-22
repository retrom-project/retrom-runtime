import {afterEach, expect, it, vi} from "vitest";
import {rangePolicy} from "../provider/content-policies.js";
import {contentHash} from "../runtime/identity.js";
import {CatSystem2Content} from "./content.js";

const indexURL = new URL("/api/v1/runs/one/resources/index/game", location.href).href;
const files = [{path: "config/startup.xml", sizeBytes: 24, sha256: "b".repeat(64),
  url: "/api/v1/runs/one/resources/startup", mediaType: "text/xml"},
{path: "game.int", sizeBytes: 10_000_000, sha256: "a".repeat(64),
  url: "/api/v1/runs/one/resources/archive", mediaType: "application/octet-stream"}];
const treeDigest = (entries = files) => contentHash(entries.map(file => ({...file, logicalKey: file.path, name: file.path})), "TREE");

function fixture(entries = files) {
  const fetch = vi.fn(async () => Response.json({schemaVersion: 1, files: entries}));
  vi.stubGlobal("fetch", fetch);
  const policy = rangePolicy("ASYNC", 16_000_000);
  const reader = {sizeBytes: 10_000_000, readInto: vi.fn(async (offset: number, destination: Uint8Array) => {
    destination.fill(offset); return destination.length;
  }), tryReadInto: vi.fn(() => null), close: vi.fn(async () => {})};
  const open = vi.fn(async () => reader as never);
  const content = new CatSystem2Content({assetIndex: {}, contentSession: {open, inputPolicy: () => policy,
    materialize: vi.fn(), closeFile: vi.fn()}});
  return {content, fetch, open, reader};
}

afterEach(() => vi.unstubAllGlobals());

it("validates the tree without reading bytes and reads exact ranges by the PRELOAD-compatible file identity", async () => {
  const f = fixture();
  const mounted = await f.content.load(indexURL, treeDigest());
  expect(f.open).not.toHaveBeenCalled();
  const archive = mounted.get("game.int")!;
  await expect(archive.read(17, 3)).resolves.toEqual(Uint8Array.of(17, 17, 17));
  await expect(archive.read(5, 2)).resolves.toEqual(Uint8Array.of(5, 5));
  expect(f.open).toHaveBeenCalledOnce();
  expect(f.open).toHaveBeenCalledWith(expect.objectContaining({identity: {kind: "INDEX_ENTRY", logicalPath: "game.int",
    projectDigest: treeDigest()}, transport: "RANGE_REQUIRED", purpose: "GAME"}), expect.anything(), expect.anything());
  expect(f.reader.readInto.mock.calls.map(([offset, bytes]) => [offset, bytes.length])).toEqual([[17, 3], [5, 2]]);
  await f.content.close();
  expect(f.reader.close).toHaveBeenCalledOnce();
  await expect(archive.read(1, 1)).rejects.toThrow();
});

it.each(["changed digest", "case collision", "external origin"]) ("rejects an index with %s before opening readers", async issue => {
  const entries = structuredClone(files);
  if (issue === "changed digest") {entries[0].sha256 = "c".repeat(64);}
  if (issue === "case collision") {entries.push({...entries[1], path: "gAmE.INT"});}
  if (issue === "external origin") {entries[0].url = "https://elsewhere.test/game";}
  const f = fixture(entries);
  await expect(f.content.load(indexURL, issue === "changed digest" ? treeDigest() : treeDigest(entries))).rejects.toThrow();
  expect(f.open).not.toHaveBeenCalled();
  await f.content.close();
});
