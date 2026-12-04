import {spawnSync} from "node:child_process";
import {describe, expect, it} from "vitest";

import {emulatorJsProviderDefinition} from "./catalog.js";
import {emulatorJsSourceCatalog} from "./source-catalog.js";

describe("EmulatorJS Provider source catalog", () => {
  it("keeps frontend and each historical core in independently pinned archives", () => {
    const frontend = emulatorJsSourceCatalog.releases[0];
    expect(frontend.members.some(member => member.path.startsWith("data/cores/"))).toBe(false);
    const components = emulatorJsSourceCatalog.components;
    expect(components).toHaveLength(35);
    expect(components.filter(source => source.id.startsWith("emulatorjs-core-"))).toHaveLength(34);
    const owners = new Map<string, string>();
    for (const source of [frontend, ...components]) {
      expect(source.archive.url).toBe(`${source.repository}/releases/download/${source.tag}/${source.archive.name}`);
      expect(source.commit).toMatch(/^[a-f0-9]{40}$/u);
      for (const member of source.members) {
        expect(owners.has(member.path), `${member.path} claimed by multiple archives`).toBe(false);
        owners.set(member.path, source.id);
        expect(member.sha256).toMatch(/^[a-f0-9]{64}$/u);
      }
    }
    for (const core of ["freeintv", "genesis_plus_gx_wide"]) {
      const source = components.find(source => source.id === `emulatorjs-core-${core}`);
      expect(source?.members.some(member => member.path === `data/cores/${core}-wasm.data`)).toBe(true);
      expect(source?.licenseRoots).toEqual([`licenses/cores/${core}`]);
    }
    expect(components.some(source => source.id === "emulatorjs-shared-metadata" &&
      source.members.some(member => member.path === "data/cores/cores.json"))).toBe(true);
  });

  it("pins DOSBox Pure to the published Content I/O core release", () => {
    expect(emulatorJsSourceCatalog.developmentForks.map(fork => fork.runtimeCore)).not.toContain("dosbox_pure");
    const release = emulatorJsSourceCatalog.forks.find(fork => fork.runtimeCore === "dosbox_pure");
    expect(release)
      .toMatchObject({repository: "https://github.com/retrom-project/dosbox-pure",
        tag: "retrom-core-g3a5222c97456-r2", commit: "49c837589408822773374a951254aafad35a3026",
        adapterAbi: "emulatorjs-content-io-v1"});
    const target = emulatorJsProviderDefinition.targets.find(value => value.id === "dosbox-pure");
    const core = release?.assets.find(value => value.filename === "dosbox_pure-thread-wasm.data");
    const report = release?.assets.find(value => value.filename === "rpg-runtime-release.json");
    expect(target?.implementation).toMatchObject({
      coreSha256: core?.sha256, coreSizeBytes: core?.sizeBytes, artifactSetSha256: report?.sha256,
    });
  });

  it("loads directly in Node for the PFB provider watcher", () => {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e",
      'import("./src/providers/emulatorjs/source-catalog.ts")'], {cwd: process.cwd(), encoding: "utf8"});
    expect(result.status, result.stderr).toBe(0);
  });

  it("pins every internal release used by the provider without host selection data", () => {
    const declared = [...new Set(emulatorJsProviderDefinition.targets.map((target) =>
      String(target.implementation.release)))].sort();
    expect(emulatorJsSourceCatalog.releases.map((release) => release.id).sort()).toEqual(declared);
    for (const release of emulatorJsSourceCatalog.releases) {
      expect(release.commit).toMatch(/^[0-9a-f]{40}$/u);
      expect(release.archive.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(release.archive.url).toBe(
        `${release.repository}/releases/download/${release.tag}/${release.archive.name}`,
      );
      expect(JSON.stringify(release)).not.toMatch(/selected|targetId|platform/u);
    }
    const overrides = emulatorJsProviderDefinition.targets.filter((target) =>
      target.implementation.artifactFlavor === "OVERRIDE" ||
      target.implementation.runtimeCore === "puae" && target.implementation.artifactFlavor === "THREAD_WASM" ||
      ["daphne", "dosbox_pure", "fbneo", "azahar"].includes(target.implementation.runtimeCore) ||
      target.implementation.runtimeCore === "genesis_plus_gx");
    expect([...emulatorJsSourceCatalog.overrides, ...emulatorJsSourceCatalog.forks, ...emulatorJsSourceCatalog.developmentForks, ...emulatorJsSourceCatalog.developmentCores.map(core => ({runtimeCore: core.id}))].map((override) => override.runtimeCore).sort())
      .toEqual([...new Set(overrides.map((target) => target.implementation.runtimeCore))].sort());
    expect(emulatorJsSourceCatalog.overrides).toEqual([]);
  });
});
