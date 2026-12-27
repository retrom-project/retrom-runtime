import {describe, expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";
import {contentHash} from "../runtime/identity.js";
import type {RuntimeContentFile} from "../runtime/types.js";
import {j2me as j2meParameters} from "../providers/retrom-runtime/target-parameters.js";
import {targetEnvelope} from "../../tests/provider-fixtures.js";
import {j2meScreenSizes, parseJ2meScreenSize} from "./parameters.js";

const jarDigest = "a".repeat(64);
const coreFingerprint = "b".repeat(64);
const directory = {platformId: "j2me", defaultCoreId: "j2me", allowedCoreIds: ["j2me"]};
const jarFiles: RuntimeContentFile[] = [{logicalKey: "tower.jar", name: "tower.jar", sha256: jarDigest, sizeBytes: 4096}];
const fingerprints = {"retrom-runtime/j2me": coreFingerprint};

describe("J2ME screenSize option contract", () => {
  it("exposes optional screenSize presets on the j2me Target schema", () => {
    const provider = runtimeCatalog().providers.find(item => item.providerId === "retrom-runtime");
    const target = provider?.targets.find(item => item.id === "j2me");
    expect(target?.targetOptionsSchema).toEqual({
      type: "object",
      additionalProperties: false,
      required: [],
      properties: {
        screenSize: {type: "string", enum: [...j2meScreenSizes]},
      },
    });
  });

  it("omits screenSize by default while supporting explicit presets and legacy saves", () => {
    const configured = configureRuntime({platformId: "j2me", coreIds: ["j2me"], files: jarFiles});
    expect(configured).toEqual({
      content: {kind: "SINGLE_FILE", entryFile: "tower.jar"},
    });
    expect(prepareRuntime({directory, config: configured, files: jarFiles, fingerprints}).targetOptions)
      .toEqual({});

    const romHash = contentHash(jarFiles, "FILE");
    const savedBase = {
      coreId: "j2me",
      providerId: "retrom-runtime",
      targetId: "j2me",
      coreFingerprint,
      romHash,
      checkpointFormat: "j2me-rms-bundle-v1-storage-v1",
      content: {kind: "SINGLE_FILE", entryFile: "tower.jar"},
    };
    const restoredDefault = prepareRuntime({
      directory,
      config: configured,
      files: jarFiles,
      fingerprints,
      savedContext: {...savedBase, runtimeOptions: {}},
    });
    expect(restoredDefault.targetOptions).toEqual({});

    const restoredPreset = prepareRuntime({
      directory,
      config: configured,
      files: jarFiles,
      fingerprints,
      savedContext: {...savedBase, runtimeOptions: {screenSize: "128x128"}},
    });
    expect(restoredPreset.targetOptions).toEqual({screenSize: "128x128"});
  });

  it("maps every screenSize preset to J2meParameters and rejects invalid values", () => {
    const baseEnvelope = targetEnvelope("j2me");
    expect(j2meParameters({...baseEnvelope, targetOptions: {}}).viewport).toBeUndefined();
    for (const screenSize of j2meScreenSizes) {
      const prepared = prepareRuntime({
        directory,
        config: {content: {kind: "SINGLE_FILE", entryFile: "tower.jar"}, cores: {j2me: {options: {screenSize}}}},
        files: jarFiles,
        fingerprints,
      });
      expect(prepared.targetOptions).toEqual({screenSize});
      const params = j2meParameters({...baseEnvelope, targetOptions: {screenSize}});
      expect(params.viewport).toEqual(parseJ2meScreenSize(screenSize));
    }
    for (const invalid of ["auto", "999x999"]) {
      expect(() => j2meParameters({...baseEnvelope, targetOptions: {screenSize: invalid}}))
        .toThrow("PROVIDER_LAUNCH_REQUEST_INVALID");
      expect(() => prepareRuntime({
        directory,
        config: {content: {kind: "SINGLE_FILE", entryFile: "tower.jar"}, cores: {j2me: {options: {screenSize: invalid}}}},
        files: jarFiles,
        fingerprints,
      })).toThrow("RUNTIME_OPTIONS_INVALID");
    }
    expect(() => prepareRuntime({
      directory,
      config: {content: {kind: "SINGLE_FILE", entryFile: "tower.jar"}, cores: {j2me: {options: {extra: "nope"}}}},
      files: jarFiles,
      fingerprints,
    })).toThrow("RUNTIME_OPTIONS_INVALID");
  });
});
