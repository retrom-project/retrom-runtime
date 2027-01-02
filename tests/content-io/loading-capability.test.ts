import {expect, it} from "vitest";
import {emulatorJsProviderDefinition} from "../../src/providers/emulatorjs/catalog.js";
import {retromRuntimeProviderDefinition} from "../../src/providers/retrom-runtime/catalog.js";
import {validateProviderLaunchRequest} from "../../src/provider/module-api.js";
import {wasmEnvelope} from "../provider-fixtures.js";
import {projectProviderManifest} from "../../src/provider/manifest.js";

it.each([
  ["rpgmaker-mv", "ON_DEMAND_AND_PRELOAD"],
  ["rpgmaker-mz", "ON_DEMAND_AND_PRELOAD"],
  ["siglus", "ON_DEMAND_AND_PRELOAD"],
  ["reallive", "ON_DEMAND_AND_PRELOAD"],
  ["avg32", "ON_DEMAND_AND_PRELOAD"],
  ["tyranoscript", "ON_DEMAND_AND_PRELOAD"],
  ["onscripter-yuri", "ON_DEMAND_AND_PRELOAD"],
  ["fake08", "PRELOAD_ONLY"],
  ["flash-ruffle", "PRELOAD_ONLY"],
  ["mame-apple2", "PRELOAD_ONLY"],
  ["mame-apple2e", "PRELOAD_ONLY"],
  ["mame-atom", "PRELOAD_ONLY"],
  ["mame-pv1000", "PRELOAD_ONLY"],
  ["mame-coleco", "PRELOAD_ONLY"],
  ["mame-sg1000", "PRELOAD_ONLY"],
  ["mame-arcade", "ON_DEMAND_AND_PRELOAD"],
  ["rpgmaker-2000", "ON_DEMAND_AND_PRELOAD"],
  ["rpgmaker-2003", "ON_DEMAND_AND_PRELOAD"],
  ["system3", "ON_DEMAND_AND_PRELOAD"],
  ["xsystem35", "ON_DEMAND_AND_PRELOAD"],
  ["xsystem4", "ON_DEMAND_AND_PRELOAD"],
  ["ai5", "ON_DEMAND_AND_PRELOAD"],
  ["love2d", "ON_DEMAND_AND_PRELOAD"],
  ["shiina", "ON_DEMAND_AND_PRELOAD"],
  ["wolf", "ON_DEMAND_AND_PRELOAD"],
  ["qlie", "ON_DEMAND_AND_PRELOAD"],
  ["n2system", "ON_DEMAND_AND_PRELOAD"],
  ["majiro", "ON_DEMAND_AND_PRELOAD"],
  ["nexas", "ON_DEMAND_AND_PRELOAD"],
  ["j2me", "PRELOAD_ONLY"],
])("publishes the actual game loading capability for %s", (id, capability) => {
  const target = projectProviderManifest(retromRuntimeProviderDefinition).targets.find(target => target.id === id);
  expect(target).toBeDefined();
  expect(Reflect.get(target!.capabilities, "contentLoading")).toBe(capability);
});

it.each([
  ["dosbox-pure", "ON_DEMAND_AND_PRELOAD"],
  ["puae", "ON_DEMAND_AND_PRELOAD"],
  ["mgba", "PRELOAD_ONLY"],
])("uses the same capability projection for EmulatorJS %s", (id, capability) => {
  const target = projectProviderManifest(emulatorJsProviderDefinition).targets.find(target => target.id === id);
  expect(target).toBeDefined();
  expect(Reflect.get(target!.capabilities, "contentLoading")).toBe(capability);
});

it("rejects a Host envelope that changes the loading capability of the bound Target", () => {
  const envelope = wasmEnvelope();
  expect(() => validateProviderLaunchRequest(envelope, retromRuntimeProviderDefinition)).not.toThrow();
  envelope.runtime.capabilities.contentLoading = "ON_DEMAND_AND_PRELOAD";
  expect(() => validateProviderLaunchRequest(envelope, retromRuntimeProviderDefinition)).toThrow("PROVIDER_LAUNCH_REQUEST_INVALID");
  delete envelope.runtime.capabilities.contentLoading;
  expect(() => validateProviderLaunchRequest(envelope, retromRuntimeProviderDefinition)).toThrow("PROVIDER_LAUNCH_REQUEST_INVALID");
});
