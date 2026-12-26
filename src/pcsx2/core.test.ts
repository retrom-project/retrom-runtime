import {retromRuntimeProviderDefinition} from "../providers/retrom-runtime/catalog.js";
// @vitest-environment jsdom
import {afterEach, expect, it, vi} from "vitest";
import {loadPcsx2} from "./core.js";
import {materializeFileBytes} from "../provider/content-inputs.js";
import {contentSessionFixture} from "../../tests/content-session-fixture.js";

vi.mock("../provider/content-inputs.js", () => ({materializeFileBytes: vi.fn(async () => new Uint8Array([1]))}));
afterEach(() => {vi.restoreAllMocks(); document.body.replaceChildren();});

it("resolves relative Provider assets for PCSX2 in a blank child frame", async () => {
  const frame = document.createElement("iframe"); document.body.append(frame);
  const win = frame.contentWindow;
  if (!win) {throw Error("frame missing");}
  const module = {RETROM_PCSX2_ABI: "pcsx2-host-v1"};
  Object.assign(URL, {createObjectURL: vi.fn(() => "blob:http://localhost/verified"), revokeObjectURL: vi.fn()});
  Object.assign(win, {__RETROM_PCSX2_CORE_MODULE_V1__: module});
  const append = vi.spyOn(win.document.head, "append").mockImplementation((...nodes) => {
    const script = nodes[0] as HTMLScriptElement;
    expect(script.src).toBe("blob:http://localhost/verified");
    queueMicrotask(() => script.dispatchEvent(new Event("load")));
  });
  const target = retromRuntimeProviderDefinition.targets.find(item => item.id === "pcsx2-ps2")!;
  const assetIndex = Object.fromEntries(target.assetPaths.filter(path => path.startsWith("assets/pcsx2/"))
    .map(path => [path, {sizeBytes: 1, sha256: "a".repeat(64)}]));
  const owner = contentSessionFixture(location.origin, undefined, "pcsx2-ps2");
  const result = await loadPcsx2({
    runtimeBaseUrl: "/provider/assets/pcsx2/",
    assetIndex,
    disc: {kind: "SEEKABLE_BLOB", rangeRequired: true, url: "/disc.chd", sizeBytes: 10, sha256: "b".repeat(64)},
    bios: [{logicalName: "scph39001.bin", virtualPath: "bios/scph39001.bin", url: "/bios.bin", sizeBytes: 4194304, sha256: "c".repeat(64)}],
    options: {},
  }, win, undefined, owner.session);
  expect(result.module).toBe(module);
  expect(append).toHaveBeenCalledOnce();
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  result.close(); result.close();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(4);
  expect(materializeFileBytes).toHaveBeenCalledWith(
    owner.session,
    {url: new URL("/provider/assets/pcsx2/pcsx2-wasm.wasm", window.location.href).href, sizeBytes: 1, sha256: "a".repeat(64)},
    expect.objectContaining({mode: "EAGER", result: "BYTES"}),
    "CORE_ASSET",
    undefined,
    expect.any(Function),
  );
  await owner.close();
});
