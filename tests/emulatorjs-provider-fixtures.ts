import type {LaunchEnvelopeV1} from "../src/provider/module-api.js";

const digest = "a".repeat(64);
const bundleDigest = "b".repeat(64);

export function launchEnvelope(): LaunchEnvelopeV1 {
  return {
    resources: [{
      kind: "ROM_BLOB", ordinal: 0, rangeRequired: false, role: "game",
      sha256: digest, sizeBytes: 128, url: "/runtime/content/game/game.nes",
    }],
    restore: null,
    runtime: {
      coreId: "fixture-core", coreFingerprint: digest, romHash: digest,
      bundleSha256: bundleDigest,
      capabilities: {
        contentLoading: "PRELOAD_ONLY", checkpoint: true, frameCounter: true, frameMode: "SAME_ORIGIN_BLANK",
        inputFilter: true, multiplayer: {maxPorts: 4, mediaStream: true, remoteInput: true, rollback: false},
        nativeSettings: true, pause: true, requiresThreads: false,
        screenshot: true, standardGamepad: true,
        videoModes: ["adaptive-sharpen", "original", "pixel", "sharp-bilinear", "smooth"], volume: true,
      },
      checkpoint: {semantics: "INSTANT", maxBytes: 268435456, readFormats: ["emulatorjs-state-v1-storage-v1"], writeFormat: "emulatorjs-state-v1-storage-v1"},
      moduleSha256: digest,
      moduleUrl: `/runtime/providers/emulatorjs/${bundleDigest}/client.mjs`,
      providerApiVersion: 1,
      providerId: "emulatorjs",
      providerVersion: "0.0.0-dev",
      runtimeBaseUrl: `/runtime/providers/emulatorjs/${bundleDigest}/`,
      targetId: "fceumm",
    },
    schemaVersion: 1,
    session: {
      coreName: "FCEUmm",
      id: "018f0f31-26fe-7a31-9d61-4ec92f16d4c3", mode: "SINGLE", platformName: "NES",
      purpose: "PRODUCT", returnTo: "/games/fixture", title: "Fixture", warnings: [],
    },
    targetOptions: {dosEntryPath: null},
  };
}
