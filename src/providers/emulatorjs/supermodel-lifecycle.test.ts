import {afterEach, expect, it, vi} from "vitest";

import {supermodelZipFetchPolicy} from "../../provider/content-policies.js";
import {bootstrapContentSession} from "../../content-io/bootstrap.js";
import {launchEnvelope} from "../../../tests/emulatorjs-provider-fixtures.js";
import {createEmulatorJsPlayer} from "./provider-runtime.js";

afterEach(() => {document.body.replaceChildren(); vi.clearAllMocks();});

it("keeps the Model 3 ZIP seekable on demand and reads its native state through the maintained 4.2.3 frontend", async () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
  runtimeWindow.Response = Response;
  runtimeWindow.fetch = fetch;
  const envelope = launchEnvelope();
  envelope.runtime.targetId = "supermodel";
  envelope.session.purpose = "REVIEW_PREVIEW";
  Object.assign(envelope.resources[0], {
    kind: "SEEKABLE_BLOB", rangeRequired: true, sizeBytes: 76_305_000, url: "/runtime/content/game/srally2.zip",
  });
  const player = await createEmulatorJsPlayer(envelope, {
    loadRestore: vi.fn(async () => null),
    mountFrame: vi.fn(async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin})),
    reportDiagnostic: vi.fn(), signal: new AbortController().signal,
  }, {
    "assets/4.2.3/data/cores/supermodel-wasm.data": {
      sha256: "5a82e667ba2ac5bd457676ee1b2c22f20944d708267a4b3a2b6b019da533aeb9", sizeBytes: 1365425,
    },
  });
  try {
    const mounting = player.mount(document.createElement("div"));
    const mounted = mounting.then(() => null, (error: unknown) => error);
    await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
    expect(bootstrapContentSession).toHaveBeenCalledWith(expect.objectContaining({fetchPolicy: supermodelZipFetchPolicy}));
    const nodes = new Map<string, {usedBytes: number; stream_ops: Record<string, unknown>}>();
    const fs = {
      writeFile: (path: string, bytes: Uint8Array) => {nodes.set(path, {usedBytes: bytes.length, stream_ops: {}});},
      lookupPath: (path: string) => ({node: nodes.get(path)!}),
    };
    const module = {
      FS: fs, HEAPU8: Uint8Array.of(0, 1, 2, 3), cwrap: () => () => "2|1|1",
      retromContentIOAsyncify: () => ({state: 0, State: {Normal: 0, Unwinding: 1, Rewinding: 2}, handleSleep: () => 0}),
    };
    const manager = {Module: module, getState: () => {throw new Error("EmulatorJSGetState missing");}};
    const callbacks = new Map<string, () => void>();
    const instance: {
      Module: typeof module;
      on: (event: string, callback: () => void) => void;
      downloadType: {rom: {dontExtractIfCore: string[]}};
      gameManager?: typeof manager;
    } = {
      Module: module,
      on: (event, callback) => {callbacks.set(event, callback);},
      downloadType: {rom: {dontExtractIfCore: []}},
    };
    runtimeWindow.EJS_emulator = instance;
    const start = runtimeWindow.document.createElement("button");
    start.className = "ejs_start_button";
    start.onclick = () => {
      callbacks.get("saveDatabaseLoaded")?.();
      const marker = runtimeWindow.EJS_gameUrl as File;
      fs.writeFile(marker.name, new Uint8Array([0]));
      instance.gameManager = manager;
      (runtimeWindow.EJS_onGameStart as () => void)();
    };
    runtimeWindow.document.body.append(start);
    (runtimeWindow.EJS_ready as () => void)();
    expect(await mounted).toBeNull();
    expect(instance.downloadType.rom.dontExtractIfCore).toContain("supermodel");
    expect(runtimeWindow.EJS_startOnLoaded).toBe(false);
    expect(runtimeWindow.EJS_dontExtractRom).toBe(true);
    expect((runtimeWindow.EJS_gameUrl as File).name).toBe("srally2.zip");
    expect((runtimeWindow.EJS_gameUrl as File).size).toBeLessThan(64);
    expect(nodes.get("srally2.zip")?.usedBytes).toBe(76_305_000);
    expect(instance.gameManager?.getState()).toEqual(Uint8Array.of(1, 2));
    expect(player.getState()).toBe("RUNNING");
  } finally {
    await player.exit();
    frame.remove();
  }
});

vi.mock("../../content-io/bootstrap.js", () => ({bootstrapContentSession: vi.fn(async () => ({
  open: vi.fn(async (source: {sizeBytes: number}) => ({
    abi: "content-io-v1", id: "supermodel-fixture", sizeBytes: source.sizeBytes,
    tryReadInto: vi.fn(() => null),
    readInto: vi.fn(async (_offset: number, bytes: Uint8Array) => bytes.byteLength),
    close: vi.fn(async () => {}),
  })),
  materialize: vi.fn(() => {throw new Error("EAGER_ROM_DOWNLOAD");}),
  close: vi.fn(async () => {}),
  fail: vi.fn(),
}))}));

// These lifecycle cases stop at the native boundary; core byte integrity is exercised separately.
vi.mock("../../provider/core-assets.js", () => ({loadCoreAsset: vi.fn(async () => new Uint8Array([1]))}));
