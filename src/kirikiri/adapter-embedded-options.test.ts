import {afterEach, describe, expect, it, vi} from "vitest";
import {config, enableRuntimeFeatures, fakeVlfs, loadCore, loadVlfs, mockDownloads, type HostWindow} from "../../tests/kirikiri-adapter-fixture.js";
import {currentWindowHost} from "../../tests/provider-adapter-fixture.js";
import {createRuntime} from "../index.js";
import {KirikiriContent} from "./content.js";
import * as embeddedOptions from "./embedded-options.js";

function setup() {
  enableRuntimeFeatures();
  mockDownloads();
  vi.spyOn(KirikiriContent.prototype, "assets").mockResolvedValue({
    vlfsUrl: "https://runtime.test/vlfs.js",
    scriptUrl: "https://runtime.test/index.js",
    wasmUrl: "blob:kirikiri-verified-wasm",
    archive: new Blob([Uint8Array.of(1)]),
  });
  return fakeVlfs();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as HostWindow).Module;
  delete (window as HostWindow).VLFS;
  document.body.replaceChildren();
  document.head.querySelectorAll("script[data-runtime=kirikiri2]").forEach(script => script.remove());
});

describe("automatic KiriKiri embedded -debugwin arguments at native startup", () => {
  it("passes auto-detected -debugwin=no to Module.arguments after explicit arguments", async () => {
    const vlfs = setup();
    const resolve = vi.spyOn(embeddedOptions, "resolveKirikiriEmbeddedArguments").mockResolvedValue(["-debugwin=no"]);
    const envelope = config();
    envelope.targetOptions.engineArguments = ["-langid=chs"];
    const runtime = await createRuntime(envelope, currentWindowHost(null));
    const mounting = runtime.mount(document.createElement("div"));
    await loadVlfs(vlfs);
    const module = await loadCore(vlfs);
    await mounting;
    try {
      expect(resolve).toHaveBeenCalledWith(
        ["-langid=chs"],
        expect.arrayContaining([expect.objectContaining({path: "data.xp3"})]),
        expect.objectContaining({aborted: false}),
      );
      expect(module.arguments).toEqual(["-langid=chs", "-debugwin=no"]);
    } finally {
      await runtime.exit();
    }
  });

  it("does not fail a legacy core lacking engine-arguments ABI when -debugwin was only auto-detected", async () => {
    const vlfs = setup();
    vi.spyOn(embeddedOptions, "resolveKirikiriEmbeddedArguments").mockResolvedValue(["-debugwin=no"]);
    const runtime = await createRuntime(config(), currentWindowHost(null));
    const mounting = runtime.mount(document.createElement("div"));
    await loadVlfs(vlfs);
    const module = await loadCore(vlfs, {engineArgumentsSupported: false});
    await mounting;
    try {
      expect(module.arguments).toEqual(["-debugwin=no"]);
    } finally {
      await runtime.exit();
    }
  });
});
