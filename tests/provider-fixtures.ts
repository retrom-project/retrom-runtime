import type {LaunchEnvelopeV1} from "../src/provider/module-api.js";
import {projectProviderManifest} from "../src/provider/manifest.js";
import {retromRuntimeProviderDefinition} from "../src/providers/retrom-runtime/catalog.js";
const digest = "a".repeat(64);
const bundleDigest = "b".repeat(64);

export function wasmEnvelope(): LaunchEnvelopeV1 {
  return {
    resources: [{
      kind: "WASM4_CART" as const,
      ordinal: 0,
      rangeRequired: false,
      role: "game",
      sha256: digest,
      sizeBytes: 128,
      url: "/runtime/content/game/cart.wasm",
    }],
    restore: {kind: "HTTP", format: "wasm4-state-v1-storage-v1", sha256: digest, sizeBytes: 3, url: "/runtime/launches/id/state"},
    runtime: {
      coreId: "fixture-core", coreFingerprint: digest, romHash: digest,
      bundleSha256: bundleDigest,
      capabilities: {
        contentLoading: "PRELOAD_ONLY",
        checkpoint: true,
        frameCounter: true,
        frameMode: "SAME_ORIGIN_BLANK" as const,
        inputFilter: true,
        multiplayer: {maxPorts: 4, mediaStream: true, remoteInput: true, rollback: false},
        nativeSettings: false,
        pause: true,
        requiresThreads: false,
        screenshot: true,
        standardGamepad: true,
        videoModes: ["adaptive-sharpen", "original", "pixel", "sharp-bilinear", "smooth"],
        volume: true,
      },
      checkpoint: {semantics: "INSTANT", maxBytes: 132144, readFormats: ["wasm4-state-v1-storage-v1"], writeFormat: "wasm4-state-v1-storage-v1"},
      moduleSha256: digest,
      moduleUrl: `/runtime/providers/retrom-runtime/${bundleDigest}/client.mjs`,
      providerApiVersion: 1 as const,
      providerId: "retrom-runtime",
      providerVersion: retromRuntimeProviderDefinition.providerVersion,
      runtimeBaseUrl: `/runtime/providers/retrom-runtime/${bundleDigest}/`,
      targetId: "wasm4",
    },
    schemaVersion: 1 as const,
    session: {
      coreName: "WASM-4 Core",
      id: "018f0f31-26fe-7a31-9d61-4ec92f16d4c3",
      mode: "SINGLE" as const,
      platformName: "WASM-4",
      purpose: "PRODUCT" as const,
      returnTo: "/games/fixture",
      title: "Fixture",
      warnings: [],
    },
    targetOptions: {},
  };
}

export function rpgMvEnvelope(): LaunchEnvelopeV1 {
  const target = projectProviderManifest(retromRuntimeProviderDefinition).targets.find(
    (entry) => entry.id === "rpgmaker-mv",
  );
  if (!target || !target.checkpoint) {throw new Error("RPG Maker MV target fixture missing");}
  return {
    resources: [{
      indexUrl: `/runtime/content/web/${digest}/index.json`,
      contentDigest: digest,
      bridgeUrl: `/runtime/providers/retrom-runtime/${bundleDigest}/assets/native/bridge.js`,
      entryUrl: "https://runtime.test/__retrom/bootstrap",
      entryFile: "index.html", kind: "NATIVE_WEB",
      ordinal: 0,
      origin: "https://runtime.test",
      role: "game",
    }],
    restore: null,
    runtime: {
      coreId: "fixture-core", coreFingerprint: digest, romHash: digest,
      bundleSha256: bundleDigest,
      capabilities: target.capabilities,
      checkpoint: target.checkpoint,
      moduleSha256: digest,
      moduleUrl: `/runtime/providers/retrom-runtime/${bundleDigest}/client.mjs`,
      providerApiVersion: 1,
      providerId: "retrom-runtime",
      providerVersion: retromRuntimeProviderDefinition.providerVersion,
      runtimeBaseUrl: `/runtime/providers/retrom-runtime/${bundleDigest}/`,
      targetId: "rpgmaker-mv",
    },
    schemaVersion: 1,
    session: {
      coreName: "RPG Maker Core",
      id: "018f0f31-26fe-7a31-9d61-4ec92f16d4c3",
      mode: "SINGLE",
      platformName: "RPG Maker MV",
      purpose: "REVIEW_PREVIEW",
      returnTo: "/review/fixture",
      title: "Fixture",
      warnings: [],
    },
    targetOptions: {},
  };
}

export function targetEnvelope(targetId: string): LaunchEnvelopeV1 {
  const target = projectProviderManifest(retromRuntimeProviderDefinition).targets.find((entry) => entry.id === targetId);
  if (!target) {throw new Error(`target fixture missing: ${targetId}`);}
  let resource: LaunchEnvelopeV1["resources"][number];
  if (["rpgmaker-xp", "rpgmaker-vx", "rpgmaker-vx-ace", "dolphin-gamecube", "dolphin-wii", "pcsx2-ps2", "play-ps2", "ppsspp", "mame-arcade", "openbor", "np2kai-pc98"].includes(targetId)) {
    resource = {
      kind: "SEEKABLE_BLOB", ordinal: 0, rangeRequired: true, role: "game",
      sha256: digest, sizeBytes: 4096, url: `/runtime/content/project/${digest}/game.mkxpz`,
    };
  } else if (["rpgmaker-mv", "rpgmaker-mz"].includes(targetId)) {
    resource = {
      indexUrl: `/runtime/content/web/${digest}/index.json`,
      contentDigest: digest, entryUrl: "https://runtime.test/__retrom/bootstrap",
      bridgeUrl: `/runtime/providers/retrom-runtime/${bundleDigest}/assets/native/bridge.js`,
      entryFile: "index.html", kind: "NATIVE_WEB", ordinal: 0, origin: "https://runtime.test", role: "game",
    };
  } else if (targetId === "tyranoscript") {
    resource = {
      indexUrl: `/runtime/content/web/${digest}/index.json`,
      contentDigest: digest, entryUrl: "https://runtime.test/__retrom/bootstrap",
      bridgeUrl: `/runtime/providers/retrom-runtime/${bundleDigest}/assets/tyranoscript/bridge.js`,
      entryFile: "index.html", kind: "ISOLATED_WEB", ordinal: 0, origin: "https://runtime.test", role: "game",
    };
  } else if (["apple2-apple2js", "eka2l1", "mame-apple2", "mame-apple2e", "mame-atom", "mame-coleco", "mame-pv1000", "mame-sg1000", "bbc-jsbeeb", "samcoupe", "gbe-pokemini", "j2me", "tic80", "fake08", "flash-ruffle", "msx-webmsx", "px68k", "vmrp"].includes(targetId)) {
    resource = {kind: "ROM_BLOB", ordinal: 0, rangeRequired: false, role: "game",
      sha256: digest, sizeBytes: 128, url: targetId === "apple2-apple2js" ? "/runtime/content/game/game.dsk" : targetId === "eka2l1" ? "/runtime/content/game/game.sisx" : "/runtime/content/game/game.jar"};
  } else if (targetId === "wasm4") {
    resource = {
      kind: "WASM4_CART", ordinal: 0, rangeRequired: false, role: "game",
      sha256: digest, sizeBytes: 128, url: "/runtime/content/game/cart.wasm",
    };
  } else {
    resource = {
      contentDigest: digest, indexUrl: `/runtime/content/project/${digest}/index.json`,
      kind: "FILE_TREE", ordinal: 0, role: "game",
      ...(targetId === "catsystem2" ? {indexDigest: digest} : {}),
    };
  }
  const targetOptions = fixtureTargetOptions(targetId);
  const external = fixtureExternalFiles(targetId);
  const resources: LaunchEnvelopeV1["resources"] = [resource];
  if (external) {
    resources.push({kind: "EXTERNAL_FILE_SET", role: "external", ordinal: 0, files: external});
  }
  if (targetId === "eka2l1") {
    resources.push(
      {
        kind: "SEEKABLE_BLOB", role: "rom", ordinal: 0, rangeRequired: true,
        sha256: digest, sizeBytes: 4096, url: "/runtime/content/bios/symbian_s60v3.rom",
      },
      {
        kind: "SEEKABLE_BLOB", role: "rofs", ordinal: 0, rangeRequired: true,
        sha256: digest, sizeBytes: 4096, url: "/runtime/content/bios/symbian_s60v3.rpkg",
      },
    );
  }
  return {
    resources,
    restore: null,
    runtime: {
      coreId: "fixture-core", coreFingerprint: digest, romHash: digest,
      bundleSha256: bundleDigest,
      capabilities: target.capabilities,
      checkpoint: target.checkpoint,
      moduleSha256: digest,
      moduleUrl: `/runtime/providers/retrom-runtime/${bundleDigest}/client.mjs`,
      providerApiVersion: 1,
      providerId: "retrom-runtime",
      providerVersion: retromRuntimeProviderDefinition.providerVersion,
      runtimeBaseUrl: `/runtime/providers/retrom-runtime/${bundleDigest}/`,
      targetId,
    },
    schemaVersion: 1,
    session: {
      coreName: "Fixture Core",
      id: "018f0f31-26fe-7a31-9d61-4ec92f16d4c3", mode: "SINGLE",
      platformName: "Fixture", purpose: "PRODUCT", returnTo: "/games/fixture", title: "Fixture", warnings: [],
    },
    targetOptions,
  };
}

const fixtureExternalFileSets: Readonly<Record<string, {logicalName: string; virtualPath: string; sha256: string; sizeBytes: number; url: string}[]>> = {
  "mame-atom": [
    {logicalName: "abasic.ic20", virtualPath: "content/atom/abasic.ic20", sha256: digest, sizeBytes: 8192, url: "/runtime/content/bios/abasic.ic20"},
    {logicalName: "afloat.ic21", virtualPath: "content/atom/afloat.ic21", sha256: digest, sizeBytes: 4096, url: "/runtime/content/bios/afloat.ic21"},
  ],
  "mame-coleco": [
    {logicalName: "313_10031-4005_73108a.u2", virtualPath: "content/coleco/313_10031-4005_73108a.u2", sha256: digest, sizeBytes: 8192, url: "/runtime/content/bios/313_10031-4005_73108a.u2"},
  ],
  "mame-apple2e": [
    {logicalName: "342-0133-a.chr", virtualPath: "content/apple2e/342-0133-a.chr", sha256: digest, sizeBytes: 4096, url: "/runtime/content/bios/342-0133-a.chr"},
  ],
  "mame-apple2": [
    {logicalName: "341-0011.d0", virtualPath: "content/apple2p/341-0011.d0", sha256: digest, sizeBytes: 2048, url: "/runtime/content/bios/341-0011.d0"},
  ],
  "apple2-apple2js": [
    {logicalName: "AppleIIe.rom", virtualPath: "roms/AppleIIe.rom", sizeBytes: 16384},
    {logicalName: "apple2e-character.rom", virtualPath: "roms/apple2e-character.rom", sizeBytes: 4096},
    {logicalName: "AppleIIe_DiskII.rom", virtualPath: "roms/AppleIIe_DiskII.rom", sizeBytes: 256},
  ].map(file => ({...file, sha256: digest, url: `/runtime/content/bios/${file.logicalName}`}))
    .sort((left, right) => left.virtualPath < right.virtualPath ? -1 : 1),
  samcoupe: [
    {logicalName: "samcoupe.rom", virtualPath: "Resource/samcoupe.rom", sha256: digest, sizeBytes: 32768, url: "/runtime/content/bios/samcoupe.rom"},
  ],
  "bbc-jsbeeb": ["BASIC.ROM", "DFS-1.2.rom", "os.rom"].map(logicalName => ({
    logicalName,
    virtualPath: `roms/${logicalName === "DFS-1.2.rom" ? "b/" : ""}${logicalName}`,
    sha256: digest,
    sizeBytes: 16384,
    url: `/runtime/content/bios/${logicalName}`,
  })),
  px68k: ["cgrom.dat", "iplrom.dat"].map(logicalName => ({
    logicalName,
    virtualPath: `game/keropi/${logicalName}`,
    sha256: digest,
    sizeBytes: 128,
    url: `/runtime/content/bios/${logicalName}`,
  })),
  "pcsx2-ps2": [
    {logicalName: "scph39001.bin", virtualPath: "bios/scph39001.bin", sha256: digest, sizeBytes: 4194304, url: "/runtime/content/bios/scph39001.bin"},
  ],
  "gbe-pokemini": [
    {logicalName: "bios.min", virtualPath: "bios.min", sha256: digest, sizeBytes: 4096, url: "/runtime/content/bios/bios.min"},
  ],
};

function fixtureExternalFiles(targetId: string) {
  return fixtureExternalFileSets[targetId] ?? null;
}

const defaultFixtureTargetOptions: Readonly<Record<string, LaunchEnvelopeV1["targetOptions"]>> = {
  softpal: {language: "jp", textEncoding: "sjis"},
  ai5: {textEncoding: "auto"},
  shiina: {textEncoding: "auto"},
  wolf: {textEncoding: "auto"},
  bgi: {textEncoding: "auto"},
  cmvs: {textEncoding: "auto", engineProfile: "auto"},
  livemaker: {textEncoding: "auto"},
  qlie: {textEncoding: "auto"},
  n2system: {textEncoding: "auto"},
  majiro: {textEncoding: "auto"},
  nexas: {textEncoding: "auto"},
  yuris: {textEncoding: "auto"},
  systemnnn: {textEncoding: "auto"},
  xsystem4: {textEncoding: "auto"},
  xsystem35: {textEncoding: "auto"},
  fvp: {textEncoding: "auto"},
  love2d: {engineVersion: "auto"},
  renpy: {engineVersion: "auto"},
  siglus: {language: "chs"},
  reallive: {nls: "auto"},
  avg32: {nls: "auto"},
  "onscripter-yuri": {scriptEncoding: "utf8"},
  "kirikiri2-kag": {startupXp3Path: "data.xp3"},
  scummvm: {engineId: "sky", gameId: "sky", root: "", language: "en", platform: "pc", extra: "", guiOptions: "", filename: null},
  "mame-arcade": {machine: "mspacman"},
};

function fixtureTargetOptions(targetId: string): LaunchEnvelopeV1["targetOptions"] {
  return {...(defaultFixtureTargetOptions[targetId] ?? {})};
}

export function gamepad() {
  return {
    axes: [0.5, -0.5],
    buttons: Array.from({length: 16}, (_, index) => ({
      pressed: index === 0, touched: index === 0, value: index === 0 ? 1 : 0,
    })),
    connected: true,
    id: "fixture-pad",
    index: 0,
    mapping: "standard" as const,
    timestamp: 1,
  };
}

export function blankFrame() {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  return {contentWindow: frame.contentWindow!, element: frame, origin: location.origin};
}
