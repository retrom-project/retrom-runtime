const identities = {
  mame2003: {repository: "https://github.com/retrom-project/mame2003-libretro", baseline: "gb6c6d52d8d63", license: "LICENSE.md", source: "source.tar.gz"},
  mame2003_plus: {repository: "https://github.com/retrom-project/mame2003-plus-libretro", baseline: "g09e84fe55799", license: "LICENSE.md", source: "source.tar.gz"},
  fbalpha2012_cps2: {repository: "https://github.com/retrom-project/fbalpha2012_cps2", baseline: "g3fb5b89d2ab7", license: "LICENSE", source: "source.tar.gz"},
  parallel_n64: {repository: "https://github.com/retrom-project/parallel-n64", baseline: "g56f4daf8ec9b", license: "COPYING", source: "source.tar.gz"},
  ardens: {repository: "https://github.com/retrom-project/Ardens", baseline: "g661a7dd4febc", license: "LICENSE", source: "source.tar.gz"},
  atari800: {repository: "https://github.com/retrom-project/libretro-atari800", baseline: "g4e7fbc73765c", license: "LICENSE", source: "source.tar.gz"},
  freechaf: {repository: "https://github.com/retrom-project/FreeChaF", baseline: "g76c7a84f1f7e", license: "LICENSE", source: "source.tar.gz"},
  hatarib: {repository: "https://github.com/retrom-project/hatariB", baseline: "gcceb40a9c054", license: "LICENSE", source: "source.tar.gz"},
  sameduck: {repository: "https://github.com/retrom-project/SameBoy", baseline: "g5619abdb01ce", license: "LICENSE", source: "source.tar.gz"},
  potator: {repository: "https://github.com/retrom-project/potator", baseline: "g227c5f6f3ce7", license: "LICENSE", source: "source.tar.gz"},
  supermodel: {repository: "https://github.com/retrom-project/Libretro-Supermodel", baseline: "g84bc106b45b2", license: "LICENSE", source: "source.tar.gz", release: "4.2.3"},
  theodore: {repository: "https://github.com/retrom-project/theodore", baseline: "g4d469ce0f71e", license: "LICENSE", source: "source.tar.gz"},
  gam4980: {repository: "https://github.com/retrom-project/gam4980", baseline: "geeaa531b55e7", license: "LICENSE", source: "source.tar.gz"},
  lavaxemu: {repository: "https://github.com/retrom-project/LavaXEmu", baseline: "g889442eaea39", license: "LICENSE", source: "source.tar.gz"},
  uzem: {repository: "https://github.com/retrom-project/libretro-uzem", baseline: "gd991ee94547c", license: "LICENSE", source: "source.tar.gz"},
  o2em: {repository: "https://github.com/retrom-project/libretro-o2em", baseline: "g679d6fec0496", license: "LICENSE", source: "source.tar.gz"},
  gearboy: {repository: "https://github.com/retrom-project/Gearboy", baseline: "g340ebe3c2588", license: "LICENSE", source: "source.tar.gz"},
  lutro: {repository: "https://github.com/retrom-project/libretro-lutro", baseline: "g6224157a615b", license: "LICENSE",
    source: "source.tar.gz", adapterAbi: "emulatorjs-lutro-native-v1"},
  daphne: {repository: "https://github.com/retrom-project/daphne", baseline: "g6f1695dd1f37", license: "LICENSE",
    source: "source.tar.gz", coreAsset: "daphne-thread-wasm.data", resources: ["daphne-resources.zip"]},
  dosbox_pure: {repository: "https://github.com/retrom-project/dosbox-pure", baseline: "g3a5222c97456",
    license: "LICENSE.md", source: "source.tar.gz", coreAsset: "dosbox_pure-thread-wasm.data",
    adapterAbi: "emulatorjs-content-io-v1", release: "4.2.3"},
  bsnes: {repository: "https://github.com/retrom-project/bsnes-libretro", baseline: "g4b344745e387", license: "LICENSE.txt", source: "source.tar.gz", release: "4.2.3"},
  neocd: {repository: "https://github.com/retrom-project/neocd_libretro", baseline: "g3118c6901787", license: "LICENSE.md", source: "source.tar.gz"},
  puae: {repository: "https://github.com/retrom-project/libretro-uae", baseline: "g2245d3443cc1", license: "COPYING",
    source: "source.tar.gz", coreAsset: "puae-thread-wasm.data"},
  genesis_plus_gx: {repository: "https://github.com/retrom-project/Genesis-Plus-GX", baseline: "g63f0c6870601",
    license: "LICENSE.txt", source: "source.tar.gz"},
  quasi88: {repository: "https://github.com/retrom-project/quasi88-libretro", baseline: "g459bbc6e90ca", license: "LICENSE", source: "source.tar.gz"},
  vecx: {repository: "https://github.com/retrom-project/libretro-vecx", baseline: "g8f671cc9d737", license: "LICENSE.md", source: "source.tar.gz"},
  "81": {repository: "https://github.com/retrom-project/81-libretro", baseline: "g86decf3ee61e", license: "LICENSE", source: "source.tar.gz"},
  cap32: {repository: "https://github.com/retrom-project/libretro-cap32", baseline: "g310cc579b79b", license: "COPYING", source: "source.tar.gz"},
  crocods: {repository: "https://github.com/retrom-project/libretro-crocods", baseline: "gbe00fb904da0", license: "LICENSE", source: "source.tar.gz"},
  same_cdi: {repository: "https://github.com/retrom-project/same_cdi", baseline: "gcfb05d803f54", license: "COPYING", source: "source.tar.gz"},
  vice_xpet: {repository: "https://github.com/retrom-project/vice-libretro", baseline: "g1b4309f4d56d", license: "COPYING", source: "vice_xpet-source.tar.gz", metadata: "vice_xpet-release.json"},
  vice_xplus4: {repository: "https://github.com/retrom-project/vice-libretro", baseline: "g1b4309f4d56d", license: "COPYING", source: "vice_xplus4-source.tar.gz", metadata: "vice_xplus4-release.json"},
  vice_xvic: {repository: "https://github.com/retrom-project/vice-libretro", baseline: "g1b4309f4d56d", license: "COPYING"},
  virtualjaguar: {repository: "https://github.com/retrom-project/virtualjaguar-libretro", baseline: "3.6.1", license: "LICENSE"},
  flycast: {repository: "https://github.com/retrom-project/flycast-wasm", baseline: "1.0", license: "LICENSE",
    adapterAbi: "emulatorjs-flycast-state-v1", resources: ["flycast-rom-requirements.json"], report: "flycast.json"},
  fbneo: {repository: "https://github.com/retrom-project/FBNeo", baseline: "g6e7b7ea6c61a", license: "LICENSE",
    adapterAbi: "emulatorjs-content-result-v1", resources: ["fbneo-arcade.dat", "fbneo-content-pair.json"], report: "fbneo.json"},
  fbalpha: {repository: "https://github.com/retrom-project/fbalpha", baseline: "gb25b724ba204", license: "LICENSE",
    adapterAbi: "emulatorjs-content-result-v1", resources: ["fbalpha-arcade.dat", "fbalpha-content-pair.json"], report: "fbalpha.json"},
  azahar: {repository: "https://github.com/retrom-project/azahar", baseline: "g62cfcfb5e488", license: "LICENSE",
    adapterAbi: "emulatorjs-content-result-v1", coreAsset: "azahar-thread-wasm.data", release: "4.2.3", report: "azahar.json"},
  pcsx_rearmed: {repository: "https://github.com/retrom-project/pcsx_rearmed", baseline: "g588e1338f85a", license: "COPYING", source: "source.tar.gz"},
  mednafen_psx_hw: {repository: "https://github.com/retrom-project/beetle-psx-libretro", baseline: "g779b8942761a", license: "COPYING", source: "source.tar.gz"},
  yabause: {repository: "https://github.com/retrom-project/yabause", baseline: "g7b612a6b63dc", license: "COPYING", source: "source.tar.gz"},
  opera: {repository: "https://github.com/retrom-project/opera-libretro", baseline: "ge96e6292659b", license: "LICENSE", source: "source.tar.gz"},
  mednafen_pce: {repository: "https://github.com/retrom-project/beetle-pce-libretro", baseline: "ga178f2f002b3", license: "COPYING", source: "source.tar.gz"},
  mednafen_pcfx: {repository: "https://github.com/retrom-project/beetle-pcfx-libretro", baseline: "gb5170235dd6c", license: "COPYING", source: "source.tar.gz"},
  desmume: {repository: "https://github.com/retrom-project/desmume", baseline: "gc6317a446c31", license: "COPYING", source: "source.tar.gz"},
  desmume2015: {repository: "https://github.com/retrom-project/desmume2015", baseline: "gb4ae0af744cf", license: "COPYING", source: "source.tar.gz"},
};

export function forkReleaseFiles(catalog) {
  const forks = catalog.forks ?? [];
  if (!Array.isArray(forks) || new Set(forks.map((fork) => fork.runtimeCore)).size !== forks.length) {invalid();}
  return forks.flatMap((fork) => {
    const identity = identities[fork.runtimeCore];
    if (!identity || fork.repository !== identity.repository || !/^[0-9a-f]{40}$/u.test(fork.commit) ||
      fork.adapterAbi !== (identity.adapterAbi ?? "emulatorjs-state-v1") ||
      !new RegExp(`^retrom-core-${identity.baseline.replaceAll(".", "\\.")}-r[1-9][0-9]*(-rc\\.[1-9][0-9]*)?$`, "u")
        .test(fork.tag)) {invalid();}
    const release = identity.release ?? "4.2.3";
    const coreAsset = identity.coreAsset ?? `${fork.runtimeCore}-wasm.data`;
    const expected = [
      [coreAsset, `${release}/data/cores/${coreAsset}`],
      [identity.metadata ?? "rpg-runtime-release.json", forkMetadataPath(fork)],
      [identity.license, `${release}/licenses/forks/${fork.runtimeCore}/${identity.license}`],
      ...(identity.source ? [[identity.source, `${release}/licenses/forks/${fork.runtimeCore}/${identity.source}`]] : []),
      ...(identity.resources ?? []).map((filename) => [filename, `${release}/data/cores/${filename}`]),
      ...(identity.report ? [[identity.report, `${release}/data/cores/reports/${identity.report}`]] : []),
    ];
    if (!Array.isArray(fork.assets) || fork.assets.length !== expected.length) {invalid();}
    return expected.map(([filename, destination]) => {
      const asset = fork.assets.find((entry) => entry.filename === filename);
      if (!asset || !/^[0-9a-f]{64}$/u.test(asset.sha256) || !Number.isSafeInteger(asset.sizeBytes) ||
        asset.sizeBytes < 1 || asset.url !== `${fork.repository}/releases/download/${fork.tag}/${filename}`) {invalid();}
      return {...asset, destination, runtimeCore: fork.runtimeCore};
    });
  });
}

export function verifyForkMetadata(fork, metadata) {
  const records = identities[fork.runtimeCore]?.report ? metadata.files : metadata.assets;
  if (metadata.repository !== fork.repository || metadata.commit !== fork.commit || metadata.tag !== fork.tag ||
    metadata.adapterAbi !== fork.adapterAbi || metadata.schemaVersion !== 1 || !Array.isArray(records)) {invalid();}
  const assets = fork.assets.filter((asset) => asset.filename !== (identities[fork.runtimeCore]?.metadata ?? "rpg-runtime-release.json"));
  if (records.length !== assets.length || new Set(records.map((entry) => entry.filename)).size !== records.length) {invalid();}
  for (const asset of assets) {
    const described = records.find((entry) => entry.filename === asset.filename);
    const digest = identities[fork.runtimeCore]?.report ? described?.sha256 : described?.observedSha256;
    if (digest !== asset.sha256 || described.sizeBytes !== asset.sizeBytes) {invalid();}
  }
}

export function forkMetadataPath(fork) {
  const release = identities[fork.runtimeCore]?.release ?? "4.2.3";
  return `${release}/data/cores/reports/${fork.runtimeCore}${identities[fork.runtimeCore]?.report ? "-release" : ""}.json`;
}

function invalid() {throw new Error("EMULATORJS_FORK_RELEASE_INVALID");}
