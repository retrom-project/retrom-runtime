import type {ContentSessionClient} from "../../content-io/client.js";
import {mountFantasyConsole} from "../../fantasy-console/adapter.js";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {mountEasyRpg} from "../../easyrpg/adapter.js";
import {mountMkxp} from "../../mkxp/adapter.js";
import {mountNativeRpg} from "../../native-web/adapter.js";
import {NativeContentActivity} from "../../native-web/startup-timeout.js";
import {mountOnsYuri} from "../../ons/adapter.js";
import {mountKirikiri2} from "../../kirikiri/adapter.js";
import {mountButterscotch} from "../../butterscotch/adapter.js";
import {mountTyranoScript} from "../../tyranoscript/adapter.js";
import {mountWasm4} from "../../wasm4/adapter.js";
import {mountCatSystem2} from "../../catsystem2/adapter.js";
import {mountWolf} from "../../wolf/adapter.js";
import {targetEnvelope} from "../../../tests/provider-fixtures.js";
import {mountTargetAdapter, type TargetMountContext} from "./target-adapter.js";

vi.mock("./easyrpg-content.js", () => ({mountWithEasyRpgContent: (_envelope: unknown, _frame: unknown, _session: unknown, _signal: unknown, mount: () => unknown) => mount()}));
vi.mock("../../easyrpg/adapter.js", () => ({mountEasyRpg: vi.fn()}));
vi.mock("../../mkxp/adapter.js", () => ({mountMkxp: vi.fn()}));
vi.mock("../../native-web/adapter.js", () => ({mountNativeRpg: vi.fn()}));
vi.mock("../../ons/adapter.js", () => ({mountOnsYuri: vi.fn()}));
vi.mock("../../kirikiri/adapter.js", () => ({mountKirikiri2: vi.fn()}));
vi.mock("../../butterscotch/adapter.js", () => ({mountButterscotch: vi.fn()}));
vi.mock("../../tyranoscript/adapter.js", () => ({mountTyranoScript: vi.fn()}));
vi.mock("../../wasm4/adapter.js", () => ({mountWasm4: vi.fn()}));
vi.mock("../../catsystem2/adapter.js", async (original) => ({
  ...await original<typeof import("../../catsystem2/adapter.js")>(), mountCatSystem2: vi.fn(),
}));
vi.mock("../../wolf/adapter.js", async (original) => ({
  ...await original<typeof import("../../wolf/adapter.js")>(), mountWolf: vi.fn(),
}));
vi.mock("../../fantasy-console/adapter.js", () => ({mountFantasyConsole: vi.fn()}));
vi.mock("../../native-web/content-bridge.js", () => ({
  mountWithNativeContent: vi.fn((_envelope: unknown, _frame: unknown, _session: unknown,
    mount: (loading: NativeContentActivity, files: [], translationOverlay: ArrayBuffer | null, textHook: null) => Promise<unknown>) => mount(new NativeContentActivity(), [], null, null)),
}));
beforeEach(() => {vi.clearAllMocks();});

const assetIndex = {
  "assets/mkxp/mkxp-z_libretro.js": {sha256: "c".repeat(64), sizeBytes: 1000},
  "assets/mkxp/mkxp-z_libretro.wasm": {sha256: "d".repeat(64), sizeBytes: 2000},
};

function context(): TargetMountContext {
  return {
    contentSession: {} as ContentSessionClient, assetIndex, frame: document.createElement("iframe"), frameWindow: window,
    restorePayload: null, reportProgress: vi.fn(), reportExitRequested: vi.fn(), onDiagnostic: vi.fn(),
  };
}

describe("Provider to core-private parameters", () => {
  it("scopes CatSystem2 native storage and passes all validated overlay options", async () => {
    const envelope = targetEnvelope("catsystem2"), target = document.createElement("div");
    const storageOwner = "33333333-3333-4333-8333-333333333333";
    const overlayRoot = ".retrom/patches/chs", overlayFontPath = `${overlayRoot}/font.otf`;
    const textCodepagePath = `${overlayRoot}/metadata/text-codepage.bin`;
    envelope.targetOptions = {overlayRoot, overlayFontPath, textCodepagePath, enginePath: "engine.exe", textEncoding: "gbk"};
    await mountTargetAdapter(envelope, target, Object.assign(context(), {storageOwner}));
    expect(vi.mocked(mountCatSystem2).mock.lastCall?.[0]).toMatchObject({
      contentDigest: envelope.runtime.romHash, overlayRoot, overlayFontPath, textCodepagePath, enginePath: "engine.exe", textEncoding: "gbk",
      storageNamespace: `${storageOwner}:PRODUCT:${envelope.runtime.romHash}:${overlayRoot}`,
    });
  });

  it("scopes CatSystem2 native storage by authenticated owner, purpose and verified project", async () => {
    const envelope = targetEnvelope("catsystem2"), target = document.createElement("div");
    const alice = "33333333-3333-4333-8333-333333333333", bob = "44444444-4444-4444-8444-444444444444";
    await mountTargetAdapter(envelope, target, Object.assign(context(), {storageOwner: alice}));
    await mountTargetAdapter(envelope, target, Object.assign(context(), {storageOwner: bob}));
    await mountTargetAdapter({...envelope, session: {...envelope.session, purpose: "REVIEW_PREVIEW"}}, target,
      Object.assign(context(), {storageOwner: alice}));
    expect(vi.mocked(mountCatSystem2).mock.calls.map(([parameters]) => parameters)).toEqual([
      expect.objectContaining({contentDigest: envelope.runtime.romHash, storageNamespace: `${alice}:PRODUCT:${envelope.runtime.romHash}`}),
      expect.objectContaining({contentDigest: envelope.runtime.romHash, storageNamespace: `${bob}:PRODUCT:${envelope.runtime.romHash}`}),
      expect.objectContaining({contentDigest: envelope.runtime.romHash, storageNamespace: `${alice}:REVIEW_PREVIEW:${envelope.runtime.romHash}`}),
    ]);
  });

  it.each(["tic80", "fake08"])("passes verified cartridge identity and cancellation for %s", async (id) => {
    const request = targetEnvelope(id), options = {...context(), signal: new AbortController().signal, reportFailure: vi.fn()};
    const target = document.createElement("div");
    await mountTargetAdapter(request, target, options);
    expect(mountFantasyConsole).toHaveBeenCalledWith({core: id, contentDigest: "a".repeat(64),
      cartSizeBytes: 128, cartUrl: "/runtime/content/game/game.jar", runtimeBaseUrl: request.runtime.runtimeBaseUrl,
      assetIndex}, target, window, null, options.reportProgress, options.reportFailure, options.signal, undefined, expect.objectContaining({contentSession: expect.objectContaining({inputPolicy: expect.any(Function)}),assetIndex}));
  });
  it.each([["rpgmaker-2000", "rpg2k"], ["rpgmaker-2003", "rpg2k3"]])(
    "constructs only the EasyRPG parameters for %s", async (id, engineMode) => {
      const request = targetEnvelope(id);
      const target = document.createElement("div");
      const options = {...context(), signal: new AbortController().signal};
      await mountTargetAdapter(request, target, options);
      expect(mountEasyRpg).toHaveBeenCalledWith({
        sessionId: request.session.id, engineMode,
        projectRootUrl: `/runtime/content/project/${"a".repeat(64)}/index.json/`, rtpSource: null,
        runtimeBaseUrl: request.runtime.runtimeBaseUrl + "assets/easyrpg/",
      }, target, window, null, {
        signal: options.signal,
        reportExitRequested: options.reportExitRequested,
        tasks: options.startup,
        content: expect.objectContaining({contentSession: expect.objectContaining({inputPolicy: expect.any(Function)}), assetIndex}),
      });
      expect(JSON.stringify(request)).not.toMatch(/adapter|engineMode|generation|validationPurpose/u);
    },
  );

  it("forwards optional translation ROM_BLOB parameters to EasyRPG, mkxp-z, and WOLF adapters", async () => {
    const translation = {
      kind: "ROM_BLOB" as const,
      ordinal: 0,
      rangeRequired: false,
      role: "translation",
      sha256: "e".repeat(64),
      sizeBytes: 512,
      url: "/runtime/content/translations/zh.rthk",
    };
    const expectedTranslation = {url: translation.url, sha256: translation.sha256, sizeBytes: translation.sizeBytes};

    const easyRequest = targetEnvelope("rpgmaker-2003");
    easyRequest.resources.push(translation);
    await mountTargetAdapter(easyRequest, document.createElement("div"), {...context(), signal: new AbortController().signal});
    expect(vi.mocked(mountEasyRpg).mock.lastCall?.[0]).toMatchObject({translation: expectedTranslation});

    const mkxpRequest = targetEnvelope("rpgmaker-vx-ace");
    mkxpRequest.resources.push(translation);
    await mountTargetAdapter(mkxpRequest, document.createElement("div"), context());
    expect(vi.mocked(mountMkxp).mock.lastCall?.[0]).toMatchObject({translation: expectedTranslation});

    const wolfRequest = targetEnvelope("wolf");
    wolfRequest.resources.push(translation);
    await mountTargetAdapter(wolfRequest, document.createElement("div"), context());
    expect(vi.mocked(mountWolf).mock.lastCall?.[0]).toMatchObject({translation: expectedTranslation});
  });

  it.each([["rpgmaker-xp", 1], ["rpgmaker-vx", 2], ["rpgmaker-vx-ace", 3]] as const)(
    "constructs verified mkxp assets and exact RGSS parameters for %s", async (id, rgssVersion) => {
      const request = targetEnvelope(id);
      await mountTargetAdapter(request, document.createElement("div"), context());
      expect(vi.mocked(mountMkxp).mock.calls[0][0]).toEqual({
        core: {
          jsSha256: "c".repeat(64), jsSizeBytes: 1000,
          jsUrl: request.runtime.runtimeBaseUrl + "assets/mkxp/mkxp-z_libretro.js",
          wasmSha256: "d".repeat(64), wasmSizeBytes: 2000,
          wasmUrl: request.runtime.runtimeBaseUrl + "assets/mkxp/mkxp-z_libretro.wasm",
        },
        projectArchive: {
          kind: "SEEKABLE_BLOB", rangeRequired: true, sha256: "a".repeat(64), sizeBytes: 4096,
          url: `/runtime/content/project/${"a".repeat(64)}/game.mkxpz`,
        },
        rgssVersion, rtpArchives: [], runtimeBaseUrl: request.runtime.runtimeBaseUrl + "assets/mkxp/",
      });
    },
  );

  it.each([["rpgmaker-xp", "Standard"], ["rpgmaker-vx", "RPGVX"], ["rpgmaker-vx-ace", "RPGVXAce"]] as const)(
    "[RTP-02] names the %s RTP archive as the core looks it up from Game.ini", async (id, name) => {
      const request = targetEnvelope(id);
      const rtp = {kind: "SEEKABLE_BLOB", ordinal: 0, rangeRequired: true, role: "rtp", sha256: "e".repeat(64), sizeBytes: 8192,
        url: `/runtime/content/bios/${"e".repeat(64)}/${name}.zip`} as const;
      request.resources.push(rtp);
      await mountTargetAdapter(request, document.createElement("div"), context());
      const {kind, rangeRequired, sha256, sizeBytes, url} = rtp;
      expect(vi.mocked(mountMkxp).mock.calls[0][0].rtpArchives).toEqual([{kind, rangeRequired, sha256, sizeBytes, url, declaredName: name}]);
    },
  );

  it.each([["rpgmaker-mv", "RPGMV"], ["rpgmaker-mz", "RPGMZ"]])(
    "passes an isolated RPG bridge %s only its own parameters", async (id, bridgeProfile) => {
      const request = targetEnvelope(id);
      const options = {...context(), signal: new AbortController().signal};
      await mountTargetAdapter(request, document.createElement("div"), options);
      expect(mountNativeRpg).toHaveBeenCalledWith({
        sessionId: request.session.id, bridgeProfile,
        uniqueOrigin: "https://runtime.test",
      }, options.frame, null, options.reportExitRequested, {loading: expect.any(NativeContentActivity), signal: options.signal}, [], null);
    },
  );

  it("preserves ONS encoding and KiriKiri XP3 selection without RPG fields", async () => {
    const ons = targetEnvelope("onscripter-yuri");
    ons.targetOptions.scriptEncoding = "sjis";
    await mountTargetAdapter(ons, document.createElement("div"), context());
    expect(vi.mocked(mountOnsYuri).mock.calls[0][0]).toEqual({
      contentDigest:"a".repeat(64), scriptEncoding: "sjis", projectIndexUrl: `/runtime/content/project/${"a".repeat(64)}/index.json`,
      runtimeBaseUrl: ons.runtime.runtimeBaseUrl + "assets/ons/",
    });
    const kiri = targetEnvelope("kirikiri2-kag");
    kiri.targetOptions.startupXp3Path = "data.xp3";
    await mountTargetAdapter(kiri, document.createElement("div"), context());
    expect(vi.mocked(mountKirikiri2).mock.calls[0][0]).toEqual({
      contentDigest:"a".repeat(64), startupXp3Path: "data.xp3", engineMode: "AUTO", overlayRoot: null, overlayArchives: [],
      engineArguments: [], steamService: "DISABLED", projectIndexUrl: `/runtime/content/project/${"a".repeat(64)}/index.json`,
      runtimeBaseUrl: kiri.runtime.runtimeBaseUrl + "assets/kirikiri/",
    });
  });

  it("passes the explicit archive selection without changing exact filenames or order", async () => {
    const request = targetEnvelope("kirikiri2-kag");
    request.targetOptions.overlayArchives = ["z/second.XP3", "a, chosen.xp3"];
    await mountTargetAdapter(request, document.createElement("div"), context());
    expect(vi.mocked(mountKirikiri2).mock.calls[0][0].overlayArchives).toEqual(["z/second.XP3", "a, chosen.xp3"]);
  });

  it.each([["a.xp3", "a.xp3"], "a.xp3", ["../a.xp3"]].map(overlayArchives => ({overlayArchives})))("rejects malformed archive selections before adapter startup %#", ({overlayArchives}) => {
    const request = targetEnvelope("kirikiri2-kag"); request.targetOptions.overlayArchives = overlayArchives;
    expect(() => mountTargetAdapter(request, document.createElement("div"), context())).toThrow("PROVIDER_LAUNCH_REQUEST_INVALID");
    expect(mountKirikiri2).not.toHaveBeenCalled();
  });

  it("preserves Butterscotch project identity and session-local saves", async () => {
    const request = targetEnvelope("butterscotch-gamemaker");
    await mountTargetAdapter(request, document.createElement("div"), context());
    expect(vi.mocked(mountButterscotch).mock.calls[0][0]).toEqual({
      sessionId: request.session.id, contentDigest: "a".repeat(64),
      projectIndexUrl: `/runtime/content/project/${"a".repeat(64)}/index.json`,
      runtimeBaseUrl: request.runtime.runtimeBaseUrl + "assets/butterscotch/",
    });
  });

  it("passes isolated Web identity while preserving the host's prepared shell", async () => {
    const request = targetEnvelope("tyranoscript");
    const options = context();
    options.touchGamepadEnabled = false;
    await mountTargetAdapter(request, document.createElement("div"), options);
    expect(mountTyranoScript).toHaveBeenCalledWith({
      sessionId: request.session.id, uniqueOrigin: "https://runtime.test",
    }, options.frame, null, options.reportExitRequested, expect.objectContaining({
      touchGamepadEnabled: false, loading: expect.anything(),
    }));
  });

  it("constructs WASM-4 cart data without a fake session or adapter identity", async () => {
    const request = targetEnvelope("wasm4");
    const target = document.createElement("div");
    const options = context();
    await mountTargetAdapter(request, target, options);
    expect(mountWasm4).toHaveBeenCalledWith({
      contentDigest: "a".repeat(64), cartSizeBytes: 128, cartUrl: "/runtime/content/game/cart.wasm",
      runtimeBaseUrl: request.runtime.runtimeBaseUrl + "assets/wasm4/",
    }, target, window, null, options.reportProgress, undefined, expect.objectContaining({contentSession: expect.objectContaining({inputPolicy: expect.any(Function)}),assetIndex,signal:undefined}));
  });

  it("does not initialize a threaded core without its verified asset inventory", () => {
    expect(() => mountTargetAdapter(targetEnvelope("rpgmaker-xp"), document.createElement("div"), {
      ...context(), assetIndex: {},
    })).toThrow("PROVIDER_LAUNCH_REQUEST_INVALID");
    expect(mountMkxp).not.toHaveBeenCalled();
  });
});
