import {describe, expect, it} from "vitest";
import {forkReleaseFiles, forkMetadataPath, verifyForkMetadata} from "../scripts/emulatorjs-fork-releases.mjs";
import {emulatorJsProviderDefinition} from "../src/providers/emulatorjs/catalog.js";
import {emulatorJsSourceCatalog} from "../src/providers/emulatorjs/source-catalog.js";

it("keeps declared core identities equal to the pinned fork download bytes", () => {
  const files = forkReleaseFiles(emulatorJsSourceCatalog);
  for (const target of emulatorJsProviderDefinition.targets) {
    const implementation = target.implementation;
    const file = files.find((entry: {destination: string}) =>
      `assets/${entry.destination}` === implementation.coreAssetPath);
    if (!file) {continue;}
    expect(implementation.coreSha256, target.id).toBe(file.sha256);
    expect(implementation.coreSizeBytes, target.id).toBe(file.sizeBytes);
  }
});

function fixture() {
  const repository = "https://github.com/retrom-project/vice-libretro";
  const tag = "retrom-core-g1b4309f4d56d-r1-rc.2";
  const assets = ["vice_xvic-wasm.data", "rpg-runtime-release.json", "COPYING"].map((filename) => ({
    filename, sha256: "b".repeat(64), sizeBytes: 12,
    url: `${repository}/releases/download/${tag}/${filename}`,
  }));
  return {runtimeCore: "vice_xvic", repository, tag, commit: "a".repeat(40), adapterAbi: "emulatorjs-state-v1", assets};
}

describe("EmulatorJS fork Release inputs", () => {
  it("maps only the declared archive, provenance report and license", () => {
    const files = forkReleaseFiles({forks: [fixture()]});
    expect(files.map((file: {destination: string}) => file.destination)).toEqual([
      "4.2.3/data/cores/vice_xvic-wasm.data",
      "4.2.3/data/cores/reports/vice_xvic.json",
      "4.2.3/licenses/forks/vice_xvic/COPYING",
    ]);
  });

  it("rejects floating sources, duplicate cores and unrecognized forks", () => {
    const fork = fixture();
    for (const changed of [{...fork, tag: "latest"}, {...fork, runtimeCore: "fuse"},
      {...fork, repository: "https://example.invalid/vice-libretro"},
      {...fork, assets: fork.assets.slice(1)}]) {
      expect(() => forkReleaseFiles({forks: [changed]})).toThrow("EMULATORJS_FORK_RELEASE_INVALID");
    }
    expect(() => forkReleaseFiles({forks: [fork, fork]})).toThrow("EMULATORJS_FORK_RELEASE_INVALID");
  });

  it("cross-checks the metadata commit and every asset hash", () => {
    const fork = fixture();
    const metadata = {...fork, schemaVersion: 1, assets: fork.assets.filter((asset) =>
      asset.filename !== "rpg-runtime-release.json").map((asset) => ({
      filename: asset.filename, observedSha256: asset.sha256, sizeBytes: asset.sizeBytes,
    }))};
    expect(() => verifyForkMetadata(fork, metadata)).not.toThrow();
    expect(() => verifyForkMetadata(fork, {...metadata, commit: "c".repeat(40)}))
      .toThrow("EMULATORJS_FORK_RELEASE_INVALID");
    expect(() => verifyForkMetadata(fork, {...metadata, assets: [{...metadata.assets[0], observedSha256: "d".repeat(64)}]}))
      .toThrow("EMULATORJS_FORK_RELEASE_INVALID");
  });
});

const promotedCores = [
  ["mame2003", "mame2003-libretro", "gb6c6d52d8d63", "LICENSE.md"],
  ["mame2003_plus", "mame2003-plus-libretro", "g09e84fe55799", "LICENSE.md"],
  ["fbalpha2012_cps2", "fbalpha2012_cps2", "g3fb5b89d2ab7", "LICENSE"],
  ["parallel_n64", "parallel-n64", "g56f4daf8ec9b", "COPYING"],
  ["uzem", "libretro-uzem", "gd991ee94547c", "LICENSE"],
  ["bsnes", "bsnes-libretro", "g4b344745e387", "LICENSE.txt"],
  ["neocd", "neocd_libretro", "g3118c6901787", "LICENSE.md"],
  ["puae", "libretro-uae", "g2245d3443cc1", "COPYING"],
  ["genesis_plus_gx", "Genesis-Plus-GX", "g63f0c6870601", "LICENSE.txt"],
  ["vecx", "libretro-vecx", "g8f671cc9d737", "LICENSE.md"],
  ["81", "81-libretro", "g86decf3ee61e", "LICENSE"],
  ["cap32", "libretro-cap32", "g310cc579b79b", "COPYING"],
  ["crocods", "libretro-crocods", "gbe00fb904da0", "LICENSE"],
  ["same_cdi", "same_cdi", "gcfb05d803f54", "COPYING"],
  ["gearboy", "Gearboy", "g340ebe3c2588", "LICENSE"],
  ["lutro", "libretro-lutro", "g6224157a615b", "LICENSE"],
  ["daphne", "daphne", "g6f1695dd1f37", "LICENSE"],
  ["vice_xpet", "vice-libretro", "g1b4309f4d56d", "COPYING"],
  ["vice_xplus4", "vice-libretro", "g1b4309f4d56d", "COPYING"],
  ["pcsx_rearmed", "pcsx_rearmed", "g588e1338f85a", "COPYING"],
  ["mednafen_psx_hw", "beetle-psx-libretro", "g779b8942761a", "COPYING"],
  ["yabause", "yabause", "g7b612a6b63dc", "COPYING"],
  ["opera", "opera-libretro", "ge96e6292659b", "LICENSE"],
  ["mednafen_pce", "beetle-pce-libretro", "ga178f2f002b3", "COPYING"],
  ["mednafen_pcfx", "beetle-pcfx-libretro", "gb5170235dd6c", "COPYING"],
  ["desmume", "desmume", "gc6317a446c31", "COPYING"],
  ["desmume2015", "desmume2015", "gb4ae0af744cf", "COPYING"],
];
it.each(promotedCores)("verifies the published %s core, source archive and variant metadata", (core, repo, baseline, license) => {
  const repository = `https://github.com/retrom-project/${repo}`, tag = `retrom-core-${baseline}-r1`;
  const variant = core.startsWith("vice_");
  const release = core === "bsnes" ? "4.2.3" : "4.2.3";
  const report = variant ? `${core}-release.json` : "rpg-runtime-release.json";
  const source = variant ? `${core}-source.tar.gz` : "source.tar.gz";
  const coreAsset = ["puae", "daphne"].includes(core) ? `${core}-thread-wasm.data` : `${core}-wasm.data`;
  const assets = [coreAsset, license, source, report, ...(core === "daphne" ? ["daphne-resources.zip"] : [])].map(filename => ({filename,
    sha256: "b".repeat(64), sizeBytes: 12, url: `${repository}/releases/download/${tag}/${filename}`}));
  const fork = {runtimeCore: core, repository, tag, commit: "a".repeat(40),
    adapterAbi: core === "lutro" ? "emulatorjs-lutro-native-v1" : "emulatorjs-state-v1", assets};
  const metadata = {...fork, schemaVersion: 1, assets: assets.filter(a => a.filename !== report).map(a => ({
    filename: a.filename, observedSha256: a.sha256, sizeBytes: a.sizeBytes,
  }))};
  expect(forkMetadataPath(fork)).toBe(`${release}/data/cores/reports/${core}.json`);
  expect(forkReleaseFiles({forks: [fork]}).map((f: {destination: string}) => f.destination))
    .toContain(`${release}/data/cores/${coreAsset}`);
  expect(forkReleaseFiles({forks: [fork]}).map((f: {destination: string}) => f.destination))
    .toContain(`${release}/licenses/forks/${core}/${source}`);
  if (core === "daphne") {
    expect(forkReleaseFiles({forks: [fork]}).map((f: {destination: string}) => f.destination))
      .toContain(`${release}/data/cores/daphne-resources.zip`);
  }
  expect(() => verifyForkMetadata(fork, metadata)).not.toThrow();
  expect(() => forkReleaseFiles({forks: [{...fork, assets: assets.filter(a => a.filename !== source)}]})).toThrow();
  expect(() => verifyForkMetadata(fork, {...metadata, assets: metadata.assets.slice(1)})).toThrow();
  expect(() => verifyForkMetadata(fork, {...metadata, assets: metadata.assets.map(a => a.filename === source ? {...a, observedSha256: "c".repeat(64)} : a)})).toThrow();
});
