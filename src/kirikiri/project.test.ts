import {afterEach, describe, expect, it, vi} from "vitest";
import type {KirikiriContent} from "./content.js";
import {registerKirikiriProject} from "./project.js";

const digest = "a".repeat(64);
const indexUrl = "/runtime/content/project/index.json";
const documentBaseUrl = "http://localhost/";

function mockIndex(paths: string[]) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    schemaVersion: 1,
    files: paths.map(path => ({
      path, sizeBytes: 128, sha256: digest, mediaType: "application/octet-stream",
      url: `/runtime/content/project/${digest}/${path}`,
    })),
  })));
}

function fakeContent() {
  const register = vi.fn((_digest: string, path: string, _url: string, sizeBytes: number) => ({
    id: `file:${path}`, sizeBytes, readInto: vi.fn(), tryReadInto: vi.fn(), close: vi.fn(),
  }));
  return {register} as unknown as KirikiriContent & {register: typeof register};
}

afterEach(() => {vi.unstubAllGlobals();});

describe("registerKirikiriProject .retrom/ isolation", () => {
  const indexFiles = [
    "data.xp3",
    "startup.tjs",
    ".retrom/launches/mod.json",
    ".retrom/patches/mod/story.ks",
    ".retrom/patches/other/story.ks",
  ];

  it("excludes reserved .retrom/ files from VLFS when no overlay is selected", async () => {
    mockIndex(indexFiles);
    const vlfs = {registerContent: vi.fn()};
    const content = fakeContent();
    const result = await registerKirikiriProject(vlfs, indexUrl, documentBaseUrl, content, digest, null, []);
    expect(result.paths).toEqual(["/data.xp3", "/startup.tjs"]);
    expect(result.overlayFiles).toEqual([]);
    expect(vlfs.registerContent.mock.calls.map(call => call[0])).toEqual(["/data.xp3", "/startup.tjs"]);
    expect(content.register.mock.calls.map(call => call[1])).toEqual(["data.xp3", "startup.tjs"]);
  });

  it("registers only active .retrom/ overlay files in VLFS when overlayRoot is selected", async () => {
    mockIndex(indexFiles);
    const vlfs = {registerContent: vi.fn()};
    const content = fakeContent();
    const result = await registerKirikiriProject(vlfs, indexUrl, documentBaseUrl, content, digest, ".retrom/patches/mod", []);
    expect(result.paths).toEqual(["/data.xp3", "/startup.tjs", "/.retrom/patches/mod/story.ks"]);
    expect(result.overlayFiles).toEqual([{path: "/.retrom/patches/mod/story.ks", relativePath: "story.ks"}]);
    expect(vlfs.registerContent.mock.calls.map(call => call[0])).toEqual(["/data.xp3", "/startup.tjs", "/.retrom/patches/mod/story.ks"]);
    expect(content.register.mock.calls.map(call => call[1])).toEqual(["data.xp3", "startup.tjs", ".retrom/patches/mod/story.ks"]);
  });
});
