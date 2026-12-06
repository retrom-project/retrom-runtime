import {afterEach, expect, it, vi} from "vitest";
import {IndexedProjectContent} from "./indexed-project-content.js";
import type {AdapterContentOptions} from "./content-inputs.js";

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
  const project = new IndexedProjectContent({contentSession: {inputPolicy: () => ({maxFileBytes: 1024}), createSyncChannelGroup: group}} as unknown as AdapterContentOptions,
    "PROJECT_INDEX_INVALID", {overlayRoots: [root]});
  try {
    expect(await project.project("http://localhost/index.json", "b".repeat(64))).toEqual(paths.slice(0, 2).map(path => ({path, sizeBytes: 3})));
    for (const path of paths.slice(2)) {expect(() => project.read(path, 0, 3)).toThrow("SOURCE_INVALID");}
    await expect(project.openSyncGroup([paths[4]])).rejects.toThrow("SOURCE_INVALID");
    expect(group).not.toHaveBeenCalled();
  } finally {await project.close();}
});
