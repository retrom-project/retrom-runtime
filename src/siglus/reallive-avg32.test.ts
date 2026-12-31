import {afterEach, describe, expect, it, vi} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {retromRuntimeProviderDefinition} from "../providers/retrom-runtime/catalog.js";
import {projectProviderManifest} from "../provider/manifest.js";
import {mountRealLive} from "./reallive-adapter.js";
import {mountAvg32} from "./avg32-adapter.js";
import {decodeRealLiveSave, encodeRealLiveSave, realliveSaveFormat, type RealLiveSnapshot} from "./reallive-checkpoint.js";
import {avg32SaveFormat, decodeAvg32Save, encodeAvg32Save, hasValidAvg32Slot, type Avg32Snapshot} from "./avg32-checkpoint.js";
import {loadCoreModule} from "../provider/core-module.js";
import {eagerPolicy} from "../provider/content-policies.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {panCjkFallbackFontAssetPath} from "../provider/translation-hook.js";
import {encodeRetromTextHookBinary} from "../translation/text-hook.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";

vi.mock("../provider/core-module.js", () => ({loadCoreModule: vi.fn()}));
vi.mock("../provider/indexed-project-content.js", () => ({IndexedProjectContent: vi.fn()}));

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();});

const file = (name: string) => ({name, logicalKey: name, sizeBytes: 128, sha256: "a".repeat(64)});

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

function makeAvg32Save(header: number, slotSize: number, validSlot: number | null): Uint8Array {
  const bytes = new Uint8Array(header + slotSize * 2);
  if (validSlot !== null) {
    new DataView(bytes.buffer).setInt32(header + validSlot * slotSize, 1, true);
  }
  return bytes;
}

describe("RealLive and AVG32 configuration, checkpoints, and adapters", () => {
  it("configures and prepares RealLive with default auto NLS and shared siglus core assets", () => {
    const directory = {platformId: "reallive", defaultCoreId: "siglus", allowedCoreIds: ["siglus"]};
    const files = ["Gameexe.ini", "SEEN.TXT", "g00/bg01.g00"].map(file);
    const config = configureRuntime({...directory, coreIds: ["siglus"], files});
    expect(config).toEqual({content: {kind: "REALLIVE_PROJECT"}, cores: {siglus: {options: {nls: "auto"}}}});
    const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/reallive": "b".repeat(64)}});
    expect(prepared.targetId).toBe("reallive");
    expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE", writeFormat: "reallive-save-files-v1-storage-v1"});
    const target = retromRuntimeProviderDefinition.targets.find(t => t.id === "reallive");
    expect(target?.coreAssetPaths).toEqual(["assets/siglus/siglus.mjs", "assets/siglus/siglus_bg.wasm"]);
    const manifest = projectProviderManifest(retromRuntimeProviderDefinition);
    expect(manifest.targets.find(t => t.id === "reallive")).toMatchObject({
      capabilities: {contentLoading: "ON_DEMAND_AND_PRELOAD", checkpoint: true, standardGamepad: true},
    });
    expect(() => configureRuntime({...directory, coreIds: ["siglus"], files: ["Gameexe.ini"].map(file)})).toThrow("RUNTIME_REALLIVE_PROJECT_INVALID");
  });

  it("configures and prepares AVG32 with custom root INI (e.g. air_cn.ini) and rejects incomplete trees", () => {
    const directory = {platformId: "avg32", defaultCoreId: "siglus", allowedCoreIds: ["siglus"]};
    const files = ["air_cn.ini", "DAT/SEEN.TXT", "PDT/ALLPDT.PDL", "SAVE.SAV"].map(file);
    const config = configureRuntime({...directory, coreIds: ["siglus"], files});
    expect(config).toEqual({content: {kind: "AVG32_PROJECT"}, cores: {siglus: {options: {nls: "auto"}}}});
    const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/avg32": "c".repeat(64)}});
    expect(prepared.targetId).toBe("avg32");
    expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE", writeFormat: "avg32-save-files-v1-storage-v1"});
    expect(() => configureRuntime({...directory, coreIds: ["siglus"], files: ["setup.ini", "DAT/SEEN.TXT"].map(file)})).toThrow("RUNTIME_AVG32_PROJECT_INVALID");
  });

  it("validates RealLive checkpoints and rejects global-only saves without slot files", () => {
    const scope = `${"a".repeat(64)}:auto`;
    const valid: RealLiveSnapshot = {format: "reallive-save-files", version: 1, scope,
      files: [{path: "savedata_rs/global.sav", data: "AQID"}, {path: "savedata_rs/save000.sav", data: "BAUG"}]};
    const encoded = encodeRealLiveSave(valid, scope);
    expect(decodeRealLiveSave(encoded, scope)).toEqual(valid);

    const globalOnly: RealLiveSnapshot = {format: "reallive-save-files", version: 1, scope,
      files: [{path: "savedata_rs/global.sav", data: "AQID"}]};
    expect(() => encodeRealLiveSave(globalOnly, scope)).toThrow("REALLIVE_NO_SAVE");
  });

  it("validates AVG32 checkpoints and rejects virgin pre-allocated save files with zero valid slots", () => {
    const scope = `${"a".repeat(64)}:auto`;
    const virginBytes = makeAvg32Save(0x048c0, 0x253f8, null);
    expect(hasValidAvg32Slot(virginBytes)).toBe(false);
    const virginSnap: Avg32Snapshot = {format: "avg32-save-files", version: 1, scope,
      files: [{path: "save.sav", data: toBase64(virginBytes)}]};
    expect(() => encodeAvg32Save(virginSnap, scope)).toThrow("AVG32_NO_SAVE");

    const savedBytes = makeAvg32Save(0x048c0, 0x253f8, 1);
    expect(hasValidAvg32Slot(savedBytes)).toBe(true);
    const savedSnap: Avg32Snapshot = {format: "avg32-save-files", version: 1, scope,
      files: [{path: "save.sav", data: toBase64(savedBytes)}]};
    const encoded = encodeAvg32Save(savedSnap, scope);
    expect(decodeAvg32Save(encoded, scope)).toEqual(savedSnap);
  });

  it("mounts RealLive and AVG32 through shared siglus-host-v1 core with engine and nls options", async () => {
    const scope = `${"d".repeat(64)}:gbk`;
    const avgSnap: Avg32Snapshot = {format: "avg32-save-files", version: 1, scope,
      files: [{path: "save.sav", data: toBase64(makeAvg32Save(0x01468, 0x20000, 0))}]};
    const rlSnap: RealLiveSnapshot = {format: "reallive-save-files", version: 1, scope,
      files: [{path: "savedata_rs/save000.sav", data: "AQID"}]};

    const makeGame = (snap: unknown) => ({
      frames: () => 12,
      status: () => ({progress: true, revision: "1", changed: true}),
      acknowledge: vi.fn(),
      export: vi.fn(async () => ({snapshot: snap, revision: "1"})),
      pause: vi.fn(async () => {}),
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      volume: vi.fn(),
    });
    const avgGame = makeGame(avgSnap), rlGame = makeGame(rlSnap);
    const create = vi.fn(async (opts: Record<string, unknown>) => opts.engine === "avg32" ? avgGame : rlGame);
    const closeModule = vi.fn(), closeContent = vi.fn(async () => {});
    vi.mocked(IndexedProjectContent).mockImplementation(function () {
      return {project: vi.fn(async () => []), read: vi.fn(), close: closeContent} as unknown as IndexedProjectContent;
    });
    vi.mocked(loadCoreModule).mockResolvedValue({module: {abi: "siglus-host-v1", create},
      assets: {"siglus_bg.wasm": "blob:wasm", "font.ttf": "blob:font"}, close: closeModule});
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const content = {assetIndex: {}, contentSession: {}, onFailure: vi.fn(), signal: new AbortController().signal} as unknown as AdapterContentOptions;

    const avgAdapter = await mountAvg32(
      {contentDigest: "d".repeat(64), projectIndexURL: "http://localhost/idx", runtimeBaseURL: "http://localhost/core/", nls: "gbk"},
      document.body, window, encodeAvg32Save(avgSnap, scope), content, vi.fn(),
    );
    try {
      expect(create.mock.calls[0]?.[0]).toMatchObject({engine: "avg32", nls: "gbk", restore: avgSnap, fontURL: "blob:font"});
      expect(vi.mocked(loadCoreModule).mock.calls[0]?.[0]?.sharedAssets).toEqual(sharedVnCjkFontAsset);
      const cp = await avgAdapter.checkpoint();
      expect(cp.format).toBe(avg32SaveFormat);
    } finally {await avgAdapter.exit();}

    const rlAdapter = await mountRealLive(
      {contentDigest: "d".repeat(64), projectIndexURL: "http://localhost/idx", runtimeBaseURL: "http://localhost/core/", nls: "gbk"},
      document.body, window, encodeRealLiveSave(rlSnap, scope), content, vi.fn(),
    );
    try {
      expect(create.mock.calls[1]?.[0]).toMatchObject({engine: "reallive", nls: "gbk", restore: rlSnap, fontURL: "blob:font"});
      expect(vi.mocked(loadCoreModule).mock.calls[1]?.[0]?.sharedAssets).toEqual(sharedVnCjkFontAsset);
      const cp = await rlAdapter.checkpoint();
      expect(cp.format).toBe(realliveSaveFormat);
    } finally {await rlAdapter.exit();}

    // RealLive switches to Pan-CJK fallback font only when an Ext-CJK fontPriority translation is active.
    const hookBytes = encodeRetromTextHookBinary({version: 1, speakers: {}, byId: {}, fontPriority: true, extCjk: true, byText: {"開始": "开始𠮷"}});
    const extContent = {
      assetIndex: {[panCjkFallbackFontAssetPath]: {sha256: "f".repeat(64), sizeBytes: 16_000_000}},
      contentSession: {
        inputPolicy: () => eagerPolicy(64 * 1024 * 1024),
        open: vi.fn(async (source: {url: string}) => ({
          id: source.url, abi: "content-io-v1" as const, sizeBytes: hookBytes.byteLength,
          readInto: vi.fn(), tryReadInto: () => null, stream: async function* () {yield hookBytes;}, close: vi.fn(async () => {}),
        })),
        materialize: vi.fn(async (id: string) => ({
          kind: "BYTES" as const, bytes: hookBytes,
          receipt: {objectKey: id, storageGeneration: "g", sizeBytes: hookBytes.byteLength, localSha256: "e".repeat(64), assurance: "EXPECTED_SHA256" as const, pinnedEtag: null},
        })),
        closeFile: vi.fn(),
      },
      onFailure: vi.fn(), signal: new AbortController().signal,
    } as unknown as AdapterContentOptions;
    const extRlAdapter = await mountRealLive(
      {contentDigest: "d".repeat(64), projectIndexURL: "http://localhost/idx", runtimeBaseURL: "http://localhost/core/", nls: "gbk",
        translation: {url: "http://localhost/tr.rthk", sha256: "e".repeat(64), sizeBytes: hookBytes.byteLength}},
      document.body, window, null, extContent, vi.fn(),
    );
    try {
      expect(vi.mocked(loadCoreModule).mock.calls[2]?.[0]?.sharedAssets).toEqual({"font.ttf": panCjkFallbackFontAssetPath});
    } finally {await extRlAdapter.exit();}
  });
});
