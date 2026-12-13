import {afterEach, expect, it, vi} from "vitest";
import {zipSync} from "fflate";
import {mountFiles, planArcadeContent} from "./files.js";
import {eagerPolicy} from "../provider/content-policies.js";
import {materializeFileBytes} from "../provider/content-inputs.js";
vi.mock("../provider/content-inputs.js", async original => ({...await original<typeof import("../provider/content-inputs.js")>(),
  materializeFileBytes: vi.fn(async (_session, file: {sizeBytes: number}) => new Uint8Array(file.sizeBytes))}));
const source = {url: "/game", sha256: "a".repeat(64), sizeBytes: 143360};
const names = ["341-0011.d0", "341-0012.d8", "341-0013.e0", "341-0014.e8", "341-0015.f0", "341-0020-00.f8", "341-0036.chr", "341-0027-a.p5", "341-0028-a.rom"];
const config = {machine: "apple2p" as const, game: source, runtimeBaseUrl: "/provider/", bios: names.map(logicalName => ({...source, logicalName, sizeBytes: logicalName.endsWith(".p5") || logicalName.endsWith(".rom") ? 256 : 2048}))};
const content = {assetIndex: {}, contentSession: {inputPolicy: () => eagerPolicy(143360),
  open: async () => {throw new Error("unused");}, materialize: async () => {throw new Error("unused");}, closeFile: async () => {}}};
function fixture() {return {FS: {mkdirTree: vi.fn(), writeFile: vi.fn(), chmod: vi.fn(), ignorePermissions: true}};}
it("plans independent Range-backed game, parent, device BIOS and CHD mounts without materializing bytes", () => {
  const parent = (name: string, sha: string, sizeBytes: number) => ({url: `/${name}`, sha256: sha, sizeBytes,
    logicalName: `stored/${name}`, virtualPath: name});
  const plan = planArcadeContent({
    arcade: true, machine: "clone",
    game: {...source, sizeBytes: 256 * 1024 * 1024},
    parents: [parent("base.zip", "1".repeat(64), 300 * 1024 * 1024), parent("grand.zip", "2".repeat(64), 512 * 1024 * 1024)],
    deviceBios: [{url: "/bios", sha256: "3".repeat(64), sizeBytes: 200 * 1024 * 1024, logicalName: "segabill.zip", virtualPath: "content/roms/segabill.zip"}],
    media: [{url: "/disk", sha256: "4".repeat(64), sizeBytes: 4 * 1024 ** 3, logicalName: "disk.chd", virtualPath: "clone/disk.chd"}],
    runtimeBaseUrl: "/provider/",
  });
  expect(materializeFileBytes).not.toHaveBeenCalled();
  expect(plan.rangeFiles.map(({path, role, purpose, source: s}) => ({path, role, purpose, sizeBytes: s.sizeBytes}))).toEqual([
    {path: "clone.zip", role: "game", purpose: "GAME", sizeBytes: 256 * 1024 * 1024},
    {path: "base.zip", role: "parent", purpose: "GAME", sizeBytes: 300 * 1024 * 1024},
    {path: "grand.zip", role: "parent", purpose: "GAME", sizeBytes: 512 * 1024 * 1024},
    {path: "segabill.zip", role: "external", purpose: "FIRMWARE", sizeBytes: 200 * 1024 * 1024},
    {path: "clone/disk.chd", role: "media", purpose: "GAME", sizeBytes: 4 * 1024 ** 3},
  ]);
  expect(plan.files).toEqual([{
    path: "/content/boot.cmd",
    bytes: new TextEncoder().encode("clone -rompath /content/roms -skip_gameinfo -nothrottle -diff_directory /content/session/diff -nvram_directory /content/session/nvram"),
  }]);
});
it.each([["renegade", "m68705p5"], ["vf2", "segabill"]])("plans %s device ZIPs in the ROM search directory and rejects collisions", (machine, firmware) => {
  const device = {...source, logicalName: `${firmware}.zip`, virtualPath: `content/roms/${firmware}.zip`, sizeBytes: 200};
  const arcade = {arcade: true as const, machine, game: source, parents: [],
    deviceBios: [device], runtimeBaseUrl: "/provider/"};
  const plan = planArcadeContent(arcade);
  expect(plan.rangeFiles.map(file => file.path)).toEqual([`${machine}.zip`, `${firmware}.zip`]);
  expect(plan.files).toEqual([{path: "/content/boot.cmd",
    bytes: new TextEncoder().encode(`${machine} -rompath /content/roms -skip_gameinfo -nothrottle`)}]);
  for (const bad of [{...device, virtualPath: "../escape"}, {...device, logicalName: `${machine}.zip`, virtualPath: `content/roms/${machine}.zip`}]) {
    expect(() => planArcadeContent({...arcade, deviceBios: [bad]})).toThrow("MAME_CONTENT_INVALID");
  }
  expect(() => planArcadeContent({...arcade, deviceBios: [device, device]})).toThrow("MAME_CONTENT_INVALID");
});
afterEach(() => {vi.unstubAllGlobals(); vi.mocked(materializeFileBytes).mockReset();
  vi.mocked(materializeFileBytes).mockImplementation(async (_session, file) => new Uint8Array(file.sizeBytes));});
it("mounts the machine, Disk II card and nested controller BIOS and opens a read-only game", async () => {
  const core = fixture(); await mountFiles(core, config, content);
  expect(core.FS.writeFile).toHaveBeenCalledWith("/content/d2fdc/341-0028-a.rom", expect.any(Uint8Array));
  expect(core.FS.writeFile).toHaveBeenCalledWith("/content/a2diskiing/341-0027-a.p5", expect.any(Uint8Array));
  expect(core.FS.chmod).toHaveBeenCalledWith("/content/game.dsk", 0o444); expect(core.FS.ignorePermissions).toBe(false);
});
it("mounts a PV-1000 cartridge without requiring firmware and rejects invalid capacities", async () => {
  for (const sizeBytes of [8192, 8193, 15955, 16384, 32768]) {
    const core = fixture();
    await mountFiles(core, {...config, machine: "pv1000", bios: [], game: {...source, sizeBytes}}, content);
    expect(core.FS.writeFile).toHaveBeenCalledWith("/content/game.rom", expect.any(Uint8Array));
    expect(core.FS.writeFile).toHaveBeenCalledWith("/content/boot.cmd", new TextEncoder().encode("pv1000 -cart /content/game.rom -rompath /content -skip_gameinfo -nothrottle"));
  }
  await expect(mountFiles(fixture(), {...config, machine: "pv1000", bios: [], game: {...source, sizeBytes: 32769}}, content)).rejects.toThrow("MAME_CONTENT_INVALID");
});
it("rejects missing, duplicated and unexpected firmware before mounting anything", async () => {
  for (const bios of [config.bios.slice(0, -1), [...config.bios, config.bios[0]], [...config.bios.slice(0, -1), {...config.bios[0], logicalName: "../escape"}]]) {
    const core = fixture(); await expect(mountFiles(core, {...config, bios}, content)).rejects.toThrow("MAME_CONTENT_INVALID");
    expect(core.FS.writeFile).not.toHaveBeenCalled();
  }
});
it("loads Atom quickload media with both required firmware images and no disk expansion", async () => {
  const bytes = new Uint8Array(26), header = new DataView(bytes.buffer);
  header.setUint16(16, 0x2800, true); header.setUint16(18, 0x2800, true); header.setUint16(20, 4, true);
  vi.mocked(materializeFileBytes).mockResolvedValueOnce(bytes);
  const core = fixture();
  await mountFiles(core, {...config, machine: "atom", game: {...source, sizeBytes: bytes.length},
    bios: [{...source, logicalName: "abasic.ic20", sizeBytes: 8192}, {...source, logicalName: "afloat.ic21", sizeBytes: 4096}]}, content);
  expect(core.FS.writeFile).toHaveBeenCalledWith("/content/atom/abasic.ic20", expect.any(Uint8Array));
  expect(core.FS.writeFile).toHaveBeenCalledWith("/content/atom/afloat.ic21", expect.any(Uint8Array));
  expect(core.FS.writeFile).toHaveBeenCalledWith("/content/game.atm", bytes);
  expect(core.FS.writeFile).toHaveBeenCalledWith("/content/boot.cmd", new TextEncoder().encode('atom -pl6 "" -quickload /content/game.atm -rompath /content -skip_gameinfo -nothrottle'));
});
it("mounts Apple IIe using its own ROM set and the shared Disk II controller", async () => {
  const bios = [
    ["342-0133-a.chr", 4096], ["342-0135-b.64", 8192], ["342-0134-a.64", 8192], ["342-0132-c.e12", 2048],
    ["341-0027-a.p5", 256], ["341-0028-a.rom", 256],
  ] as const;
  const core = fixture();
  await mountFiles(core, {...config, machine: "apple2e", bios: bios.map(([logicalName, sizeBytes]) => ({...source, logicalName, sizeBytes}))}, content);
  expect(core.FS.writeFile).toHaveBeenCalledWith("/content/apple2e/342-0133-a.chr", expect.any(Uint8Array));
  expect(core.FS.writeFile).toHaveBeenCalledWith("/content/boot.cmd", new TextEncoder().encode(
    'apple2e -sl4 "" -sl6 diskiing -gameio joy -flop1 /content/game.dsk -rompath /content -skip_gameinfo -nothrottle'));
});
it("mounts a single SG-1000 or ColecoVision cartridge from a bounded ZIP", async () => {
  for (const [machine, extension, length, firmware] of [
    ["sg1000", "sg", 49152, []],
    ["coleco", "col", 32768, [{...source, logicalName: "313_10031-4005_73108a.u2", sizeBytes: 8192}]],
  ] as const) {
    const archive = zipSync({[`Game.${extension}`]: new Uint8Array(length)});
    vi.mocked(materializeFileBytes).mockResolvedValueOnce(archive);
    const core = fixture();
    await mountFiles(core, {...config, machine, bios: [...firmware], game: {...source, sizeBytes: archive.length}}, content);
    expect(core.FS.writeFile).toHaveBeenCalledWith(`/content/game.${extension}`, expect.any(Uint8Array));
    expect(core.FS.writeFile).toHaveBeenCalledWith("/content/boot.cmd", new TextEncoder().encode(
      `${machine} -cart /content/game.${extension} -rompath /content -skip_gameinfo -nothrottle`));
  }
});
it("rejects malformed cartridge ZIPs and oversized expanded media", async () => {
  for (const archive of [zipSync({"a.sg": new Uint8Array(8192), "b.sg": new Uint8Array(8192)}),
    zipSync({"../a.sg": new Uint8Array(8192)}), zipSync({"a.sg": new Uint8Array(65537)})]) {
    vi.mocked(materializeFileBytes).mockResolvedValueOnce(archive);
    const core = fixture();
    await expect(mountFiles(core, {...config, machine: "sg1000", bios: [], game: {...source, sizeBytes: archive.length}}, content))
      .rejects.toThrow("MAME_CONTENT_INVALID");
  }
});
it("rejects archive names, media paths, counts and digests that are invalid for MAME arcade", () => {
  const base = {arcade: true as const, machine: "mspacman", game: {...source, sizeBytes: 40},
    parents: [], deviceBios: [], runtimeBaseUrl: "/provider/"};
  expect(() => planArcadeContent({...base, parents: [{...source, url: "/parent", logicalName: "escape.zip", virtualPath: "../escape.zip"}]})).toThrow("MAME_CONTENT_INVALID");
  expect(() => planArcadeContent({...base, media: [{...source, url: "/disk", logicalName: "bad.chd", virtualPath: "../bad.chd"}]})).toThrow("MAME_CONTENT_INVALID");
  expect(() => planArcadeContent({...base, game: {...source, sizeBytes: 21}})).toThrow("MAME_CONTENT_INVALID");
  expect(() => planArcadeContent({...base, game: {...source, sha256: "bad"}})).toThrow("MAME_CONTENT_INVALID");
  expect(() => planArcadeContent({...base, parents: Array.from({length: 33}, (_, i) => ({...source, logicalName: `p${i}.zip`, virtualPath: `p${i}.zip`}))})).toThrow("MAME_CONTENT_INVALID");
  expect(() => planArcadeContent({...base, deviceBios: Array.from({length: 65}, (_, i) => ({...source, logicalName: `b${i}.zip`, virtualPath: `content/roms/b${i}.zip`}))})).toThrow("MAME_CONTENT_INVALID");
  expect(() => planArcadeContent({...base, media: Array.from({length: 32}, (_, i) => ({...source, logicalName: `d${i}.chd`, virtualPath: `mspacman/d${i}.chd`}))})).toThrow("MAME_CONTENT_INVALID");
});
