import {afterEach, expect, it, vi} from "vitest";
import {IndexedProjectContent} from "./indexed-project-content.js";
import {bindTargetContent} from "./target-content.js";
import type {AdapterContentOptions} from "./content-inputs.js";
import type {ContentSessionClient} from "../content-io/client.js";

afterEach(() => vi.unstubAllGlobals());

it("does not register or read metadata outside an explicit base-only engine mount", async () => {
  const paths = ["game.dat", ".retrom/patches/example/player.exe", "nested/.RETROM/launches/default.json"];
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({schemaVersion: 1,
    files: paths.map(path => ({path, sizeBytes: 3, sha256: "a".repeat(64), mediaType: "application/octet-stream", url: "/files/" + path})),
  })));
  const open = vi.fn();
  const project = new IndexedProjectContent({contentSession: {inputPolicy: () => ({maxFileBytes: 1024}), open}} as unknown as AdapterContentOptions,
    "PROJECT_INDEX_INVALID", {overlayRoots: []});
  try {
    expect(await project.project("http://localhost/index.json", "b".repeat(64))).toEqual([{path: "game.dat", sizeBytes: 3}]);
    expect(() => project.read(paths[1], 0, 3)).toThrow("SOURCE_INVALID");
    expect(open).not.toHaveBeenCalled();
  } finally {await project.close();}
});

it("preserves the complete index for content readers without an engine mount filter", async () => {
  const paths = ["game.dat", ".retrom/prepared/index.json"];
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({schemaVersion: 1,
    files: paths.map(path => ({path, sizeBytes: 3, sha256: "a".repeat(64), mediaType: "application/octet-stream", url: "/files/" + path})),
  })));
  const project = new IndexedProjectContent({contentSession: {inputPolicy: () => ({maxFileBytes: 1024})}} as unknown as AdapterContentOptions,
    "PROJECT_INDEX_INVALID");
  try {
    expect(await project.project("http://localhost/index.json", "b".repeat(64))).toEqual(paths.map(path => ({path, sizeBytes: 3})));
  } finally {await project.close();}
});


it("registers only selected overlay resources and excludes nested reserved metadata", async () => {
  const root = ".retrom/patches/chs";
  const paths = ["game.dat", root + "/script.dat", root + "/nested/.RETROM/launches/hidden.json", ".retrom/launches/chs.json", ".retrom/patches/other/script.dat"];
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({schemaVersion: 1,
    files: paths.map(path => ({path, sizeBytes: 3, sha256: "a".repeat(64), mediaType: "application/octet-stream", url: "/files/" + path})),
  })));
  const group = vi.fn();
  const asyncGroup = vi.fn();
  const project = new IndexedProjectContent({contentSession: {inputPolicy: () => ({maxFileBytes: 1024}), createSyncChannelGroup: group, createAsyncChannelGroup: asyncGroup}} as unknown as AdapterContentOptions,
    "PROJECT_INDEX_INVALID", {overlayRoots: [root]});
  try {
    expect(await project.project("http://localhost/index.json", "b".repeat(64))).toEqual(paths.slice(0, 2).map(path => ({path, sizeBytes: 3})));
    for (const path of paths.slice(2)) {expect(() => project.read(path, 0, 3)).toThrow("SOURCE_INVALID");}
    await expect(project.openSyncGroup([paths[4]])).rejects.toThrow("SOURCE_INVALID");
    await expect(project.openAsyncGroup([paths[4]])).rejects.toThrow("SOURCE_INVALID");
    expect(group).not.toHaveBeenCalled();
    expect(asyncGroup).not.toHaveBeenCalled();
  } finally {await project.close();}
});

it("opens direct async channel groups via bindTargetContent and IndexedProjectContent.openAsyncGroup", async () => {
  const paths = ["system.npf", "cg.npf"];
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({schemaVersion: 1,
    files: paths.map(path => ({path, sizeBytes: 32, sha256: "a".repeat(64), mediaType: "application/octet-stream", url: "/files/" + path})),
  })));
  const pair = new MessageChannel();
  const rawSession = {
    preloaded: false,
    open: vi.fn(async (source: {identity: {logicalPath: string}}) => ({
      id: `id:${source.identity.logicalPath}`,
      close: vi.fn(async () => undefined),
    })),
    materialize: vi.fn(),
    closeFile: vi.fn(),
    createAsyncChannelGroup: vi.fn(async (fileIds: readonly string[]) => ({
      files: fileIds.map(fileId => ({fileId, objectKey: "c".repeat(64), sizeBytes: 32})),
      port: pair.port1,
      sessionId: "11111111-1111-4111-8111-111111111111",
      channelId: "22222222-2222-4222-8222-222222222222",
      epoch: 1,
    })),
  } as unknown as ContentSessionClient;
  const bound = bindTargetContent(rawSession, {
    contentIO: {game: {mode: "RANGE", bridge: "SYNC_WORKER", result: "READER", maxFileBytes: 1024, workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT"}},
  });
  const project = new IndexedProjectContent({contentSession: bound, assetIndex: {}} as unknown as AdapterContentOptions);
  try {
    await project.project("http://localhost/index.json", "b".repeat(64));
    const group = await project.openAsyncGroup(paths);
    expect(rawSession.createAsyncChannelGroup).toHaveBeenCalledWith(["id:system.npf", "id:cg.npf"]);
    expect(group.files).toEqual([
      {path: "system.npf", fileId: "id:system.npf", objectKey: "c".repeat(64), sizeBytes: 32},
      {path: "cg.npf", fileId: "id:cg.npf", objectKey: "c".repeat(64), sizeBytes: 32},
    ]);
    expect(group.port).toBe(pair.port1);
  } finally {
    pair.port1.close();
    pair.port2.close();
    await project.close();
  }
});
