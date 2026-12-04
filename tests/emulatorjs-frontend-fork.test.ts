import {expect, it} from "vitest";
import {emulatorJsProviderDefinition} from "../src/providers/emulatorjs/catalog.ts";
import {emulatorJsSourceCatalog} from "../src/providers/emulatorjs/source-catalog.ts";
import {forkReleaseFiles} from "../scripts/emulatorjs-fork-releases.mjs";

it("loads every declared EmulatorJS target from the 4.2.3 fork", () => {
  const targets = emulatorJsProviderDefinition.targets;
  expect(targets.length).toBe(76);
  for (const target of targets) {
    expect(target.implementation.release).toBe("4.2.3");
    expect(target.assetPaths.some(path => path.includes("4.3.0-pre"))).toBe(false);
  }
  expect(emulatorJsSourceCatalog.releases).toHaveLength(1);
  expect(emulatorJsSourceCatalog.releases[0].repository).toBe("https://github.com/retrom-project/EmulatorJS");
  expect(emulatorJsSourceCatalog.releases[0].archive.url).not.toContain("4.3.0-pre");
  expect(forkReleaseFiles(emulatorJsSourceCatalog).every(file => file.destination.startsWith("4.2.3/"))).toBe(true);
});

it.each([
  ["bsnes", "c0384975cf12d2227c"],
  ["genesis_plus_gx_wide", "653b59f5b4c3147c67"],
  ["freeintv", "e5f84b6a322e5b01b0"],
  ["azahar", "ae5fb48d9662c6f1b4"],
  ["dosbox_pure", "ad4368ae51924e23f8"],
])("keeps the deployed %s core bytes during the frontend migration", (core, prefix) => {
  const target = emulatorJsProviderDefinition.targets.find(target => target.implementation.runtimeCore === core);
  expect(target?.implementation.coreSha256.startsWith(prefix)).toBe(true);
});

it("pins the verified Supermodel pedal fix with the existing state ABI", () => {
  const target = emulatorJsProviderDefinition.targets.find(target => target.implementation.runtimeCore === "supermodel");
  const fork = emulatorJsSourceCatalog.forks.find(fork => fork.runtimeCore === "supermodel");
  expect(target?.implementation.coreSha256).toBe("72583938927f7fe8afa6702ad5a17a2136bec53f06e1ebca9976045872306fc4");
  expect(fork?.tag).toBe("retrom-core-g84bc106b45b2-r2");
  expect(fork?.adapterAbi).toBe("emulatorjs-state-v1");
  expect(fork?.assets.find(asset => asset.filename === "supermodel-wasm.data")?.sha256).toBe(target?.implementation.coreSha256);
});
