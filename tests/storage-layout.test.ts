import {expect, test} from "vitest";
import {runtimeCatalog} from "../src/runtime/catalog.js";

test("declares STORE ZIP for all declared project targets and preserves native file layouts", () => {
  const bindings = runtimeCatalog().bindings;
  const projects = bindings.filter(binding => binding.storageLayout === "ZIP_STORE");
  expect(projects).toHaveLength(37);
  expect([...new Set(projects.map(binding => binding.coreId))].sort()).toEqual([
    "ai5", "artemis", "butterscotch", "catsystem2_web", "cmvs", "ethornell", "kirikiri2", "livenyan", "love", "majiro", "n2system", "nxengine", "onscripter_yuri", "opennexas", "openshiina", "qlie", "renpy_web", "rfvp", "rpgmaker", "scummvm", "siglus", "softpal", "system3", "systemnnn", "tyranoscript", "wolf_web", "xsystem35", "xsystem4", "yuris",
  ]);
  expect(projects.filter(binding => binding.coreId === "rpgmaker")).toHaveLength(7);
  for (const coreId of ["daphne", "dosbox_pure", "fceumm", "fbneo"]) {
    const selected = bindings.filter(binding => binding.coreId === coreId);
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.every(binding => binding.storageLayout === "FILES")).toBe(true);
  }
});
