import {assertFormalCoreSources} from "../scripts/release-source-policy.mjs";
import {usesPinnedCoreAssets} from "../scripts/pinned-core-release.mjs";
import {validCoreDevelopmentInput} from "../scripts/core-development-input.mjs";
import {assertScummvmCandidateMode} from "../scripts/scummvm-release.mjs";
import { readFile, readdir } from "node:fs/promises";
import { extname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {retromRuntimeProviderDefinition} from "../src/providers/retrom-runtime/catalog.js";

const root = process.cwd();

describe("independent package boundary", () => {
  it("does not import host-application modules", async () => {
    const files = await sourceFiles(join(root, "src"));
    for (const file of files) {
      const contents = await readFile(file, "utf8");
      expect(contents, file).not.toMatch(/from\s+["']@\//u);
      expect(contents, file).not.toContain("features/player/rpg-validation-protocol");
      expect(contents, file).not.toContain("lib/api/generated");
    }
  });

  it("publishes seven RPG Maker targets plus independent ONS, KiriKiri, Butterscotch, TyranoScript, Java ME and WASM-4 targets", async () => {
    const sources = JSON.parse(await readFile(join(root, "provider-sources.json"), "utf8"));
    expect(retromRuntimeProviderDefinition.providerId).toBe("retrom-runtime");
    expect(retromRuntimeProviderDefinition.targets.map((target) => target.id)).toEqual([
      "ai5", "apple2-apple2js", "artemis", "avg32", "bbc-jsbeeb", "bgi", "butterscotch-gamemaker", "catsystem2", "cmvs", "dolphin-gamecube", "dolphin-wii", "eka2l1", "fake08", "flash-ruffle", "fvp", "gbe-pokemini", "j2me", "kirikiri2-kag", "livemaker", "love2d", "majiro", "mame-apple2", "mame-apple2e", "mame-arcade", "mame-atom", "mame-coleco", "mame-pv1000", "mame-sg1000", "msx-webmsx", "n2system", "nexas", "np2kai-pc98", "nxengine", "onscripter-yuri", "openbor", "pcsx2-ps2", "play-ps2", "ppsspp", "px68k", "qlie", "reallive", "renpy", "rpgmaker-2000", "rpgmaker-2003",
      "rpgmaker-mv", "rpgmaker-mz", "rpgmaker-vx", "rpgmaker-vx-ace", "rpgmaker-xp", "samcoupe", "scummvm", "shiina", "siglus", "softpal", "system3", "systemnnn", "tic80", "tyranoscript", "vmrp", "wasm4", "wolf", "xsystem35", "xsystem4", "yuris",
    ]);
    expect(sources.localAssets.map((asset: { output: string }) => asset.output).sort()).toEqual([
      "runtime/butterscotch/worker.mjs",
      "runtime/native/bridge.js",
      "runtime/tyranoscript/bridge.js",
    ]);
    expect(JSON.stringify(sources)).not.toMatch(/runtime\/(?:v\d+|[^/]+-v\d+)\//u);
  });

  it("contains one clean Provider-private adapter role without migration-era aliases", async () => {
    expect(retromRuntimeProviderDefinition.adapters.map((adapter) => adapter.id).sort()).toEqual([
      "ai5-web", "apple2js-web", "artemis-web", "avg32-web", "butterscotch-web", "catsystem2-web", "cmvs-web", "dolphin-web", "easyrpg-web", "eka2l1-web", "ethornell-web", "fake08-web", "gbe-pokemini-web", "j2me-minijvm-web", "jsbeeb-web", "kirikiri2-web", "livenyan-web", "love-web", "majiro-web", "mame-dylink", "mkxp-libretro-web", "n2system-web", "native-web", "np2kai-web", "nxengine-web", "ons-yuri-web", "openbor-web", "opennexas-web", "openshiina-web",
      "pcsx2-web", "play-web", "ppsspp-web", "px68k-web", "qlie-web", "reallive-web", "renpy-web", "rfvp-web", "ruffle-web", "samcoupe-web", "scummvm-web", "siglus-web", "softpal-web", "system3-web", "systemnnn-web", "tic80-web", "tyranoscript-web", "vmrp-web", "wasm4-web", "webmsx-web", "wolf-web", "xsystem35-web", "xsystem4-web", "yuris-web",
    ]);
    expect(retromRuntimeProviderDefinition.adapters.map((adapter) => adapter.abi).sort()).toEqual([
      "ai5-host-v1", "apple2js-web-v1", "artemis-host-v1", "butterscotch-native-save-v1", "catsystem2-web-standalone", "cmvs-host-v1", "dolphin-host-v1", "easyrpg-save", "eka2l1-host-v1", "ethornell-host-v1", "fake08-state-v1", "gbe-pokemini-host-v1", "j2me-rms", "jsbeeb-web-v1", "kirikiri-content-io-v1", "livenyan-host-v1", "love-host-v1", "majiro-host-v1", "mkxp-content-io-v1",
      "n2system-host-v1", "native-save", "nexas-host-v1", "np2kai-host-v1", "nxengine-host-v1", "ons-content-io-v1", "openbor-host-v1", "openshiina-host-v1", "pcsx2-host-v1", "play-host-v3", "ppsspp-host-v4", "px68k-host-v1", "qlie-host-v1", "renpy-web-v1", "retrom-mame-dylink-v1", "rfvp-host-v1", "ruffle-host-v1", "samcoupe-web-v1", "scummvm-host-v1", "siglus-host-v1", "siglus-host-v1", "siglus-host-v1", "softpal-host-v1", "system3-host-v1", "systemnnn-host-v1", "tic80-pmem-v1", "tyranoscript-snapshot-v1", "vmrp-host-v1", "wasm4-state-v1", "webmsx-host-v1", "wolf-host-v1", "xsystem35-host-v1", "xsystem4-host-v1", "yuris-host-v1",
    ]);
    expect((await readdir(join(root, "assets/runtime"))).sort()).toEqual(["butterscotch", "native", "tyranoscript"]);
    for (const asset of [
      "assets/runtime/butterscotch/worker.mjs",
      "assets/runtime/native/bridge.js",
    ]) {
      expect(await readFile(join(root, asset), "utf8"), asset).not.toMatch(/RETROM|__retrom|-[vr][1-9]/u);
    }
  });

  it("ships the current license closure in the aggregate release", async () => {
    const script = await readFile(join(root, "scripts/build-release.mjs"), "utf8");
    expect(script).toContain('["LICENSE", "THIRD_PARTY_NOTICES.md"]');
    expect(script).toContain('"LICENSE", "THIRD_PARTY_NOTICES.md", "library/index.js"');
    expect(script).toContain("await rm(stage, { recursive: true, force: true })");
    expect(script).not.toContain("sourceBuilds");
  });

  it("builds and verifies the Provider bundle from the already materialized release stage", async () => {
    const release = await readFile(join(root, "scripts/build-release.mjs"), "utf8");
    const candidate = await readFile(join(root, "scripts/build-candidate.mjs"), "utf8");
    const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    expect(release).toContain("buildCurrentProviderBuild");
    expect(release.lastIndexOf("buildCurrentProviderBuild"))
      .toBeGreaterThan(release.lastIndexOf("for (const release of sources.upstreamReleases)"));
    expect(release).toContain("pinCurrentProviderRelease");
    expect(packageJson.scripts["provider:build"].split(" && ")).toEqual([
      "npm run build",
      "npm run provider:input:prepare",
      "RETROM_PROVIDER_BUILD_ONLY=1 node scripts/build-release.mjs",
    ]);
    expect(release).toContain('const requestedBuildMode = process.env.RETROM_PROVIDER_BUILD_MODE ?? "candidate"');
    expect(packageJson.scripts["provider:check"].split(" && ")).toEqual([
      "npm run provider:input:check",
      "node scripts/provider-release.mjs check",
    ]);
    expect(candidate).toContain('join(root, "release", "providers")');
    expect(candidate).not.toContain("provider-release.json");
    expect(candidate).not.toContain(".retrom-pfb-candidate.json");
    expect(candidate).not.toContain('"data", "dat", "rpgmaker"');
    expect(candidate).not.toContain('join(root, "release", "stage")');
  });

  it("keeps published core inputs fixed and rejects unpublished production overrides", async () => {
    const sources = JSON.parse(await readFile(join(root, "provider-sources.json"), "utf8"));
    expect(sources).not.toHaveProperty("sourceBuilds");
    expect(sources.upstreamReleases).toEqual(expect.arrayContaining([expect.objectContaining({
      adapterAbi: "tyranoscript-snapshot-v1",
      id: "tyranoscript",
      repository: "https://github.com/retrom-project/tyranoscript",
      tag: "retrom-core-gc8dbfd492afd-r8",
    }), expect.objectContaining({
      adapterAbi: "wasm4-state-v1",
      id: "wasm4",
      repository: "https://github.com/retrom-project/wasm4",
      tag: "retrom-core-gca2600db8de4-r1",
    })]));
    const releaseIds = sources.upstreamReleases.map((release: { id: string }) => release.id).sort();
    expect(releaseIds).toEqual(["ai5", "apple2js", "artemis", "butterscotch", "catsystem2_web", "cmvs", "crysirror", "dolphin", "easyrpg", "eka2l1", "ethornell", "fake08", "gbe_plus", "j2me", "jsbeeb", "kirikiri2", "livenyan", "love", "love12", "majiro", "mame", "mkxp", "np2kai", "nxengine", "onsyuri", "openbor", "opennexas", "openshiina", "pcsx2", "play", "ppsspp", "px68k", "renpy_web", "rfvp", "ruffle", "samcoupeweb", "scummvm", "siglus", "softpal", "system3", "systemnnn", "tic80", "tyranoscript", "vmrp", "wasm4", "webmsx", "wolf_web", "xsystem35", "xsystem4", "yuris"]);
    expect(sources.upstreamReleases).toContainEqual(expect.objectContaining({
      id: "apple2js", tag: "retrom-core-gee0aed25f73c-r1", adapterAbi: "apple2js-web-v1",
    }));
    expect(sources.developmentInputs).toEqual([]);
    expect(usesPinnedCoreAssets("crysirror")).toBe(true);
    expect(usesPinnedCoreAssets("majiro")).toBe(true);
    expect(usesPinnedCoreAssets("opennexas")).toBe(true);
    expect(() => assertFormalCoreSources(sources, {}, "v1.0.0")).not.toThrow();
    const opennexas = sources.upstreamReleases.find((release: {id: string}) => release.id === "opennexas");
    expect(opennexas).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/OpenNeXAS",
      tag: "retrom-core-g001df49c812c-r1",
      commit: "8d913fd27cf15d98bba25c8919b37de700676c49",
      adapterAbi: "nexas-host-v1",
      assets: expect.arrayContaining([
        expect.objectContaining({
          filename: "opennexas.wasm",
          sha256: "c3d8761b26e8c5331052debbf2b5cb6a036b2c37cd46824bfd4abbeade6b0d84",
        }),
      ]),
    }));
    const majiro = sources.upstreamReleases.find((release: {id: string}) => release.id === "majiro");
    expect(majiro).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/Tyranor-Next-Majiro",
      tag: "retrom-core-gfec21a99a119-r1",
      commit: "898694fd248dae10e3e6ea6ae7a00d9e6833668a",
      adapterAbi: "majiro-host-v1",
      assets: expect.arrayContaining([
        expect.objectContaining({
          filename: "majiro_bg.wasm",
          sha256: "182ddf9203aee08e374c5b1cc75a8e1a9e73cee3a1727a7eb5b0dd4d24765ef6",
        }),
      ]),
    }));
    const crysirror = sources.upstreamReleases.find((release: {id: string}) => release.id === "crysirror");
    expect(crysirror).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/CrySirror",
      tag: "retrom-core-g673bb4977612-r4",
      commit: "e58197163d8ec5f9ecea9effcd25951ada3514d9",
      adapterAbi: "crysirror-host-v1",
      assets: expect.arrayContaining([
        expect.objectContaining({
          filename: "n2system_bg.wasm",
          sha256: "a2556d874786dd7c41f175ea30541764b72aaa9a88003259ef3341a25564e758",
        }),
        expect.objectContaining({
          filename: "qlie_bg.wasm",
          sha256: "6b70db8702b6dfbdf6985491fb55368024e5d695024a4f2dd7613a6678f17014",
        }),
      ]),
    }));
    const dolphin = sources.upstreamReleases.find((release: {id: string}) => release.id === "dolphin");
    expect(dolphin).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/wasm-dolphin",
      tag: "retrom-core-ga907b37f3b9d-r5",
      commit: "28502506d0d173b6ed44e93ff2dcac1c5e0679dd",
      adapterAbi: "dolphin-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "dolphin-core-upstream.wasm",
        sha256: "9ab9c2d2bda5458d313c2ee3fd1a7bac1d8545befdd49920ab97f6dd4359bda7",
      })]),
    }));
    const pcsx2 = sources.upstreamReleases.find((release: {id: string}) => release.id === "pcsx2");
    expect(pcsx2).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/TabStationToo",
      tag: "retrom-core-gd76ba9ff3e94-r3",
      commit: "543f85c4c2da2011ceca23cf6438efa07c92824c",
      adapterAbi: "pcsx2-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "pcsx2-wasm.wasm",
        sha256: "0f61ad95c1832fc1a183c26cbbadd7da231472393f18eddf7cc92f8b98e7791e",
      })]),
    }));
    const eka2l1 = sources.upstreamReleases.find((release: {id: string}) => release.id === "eka2l1");
    expect(eka2l1).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/EKA2L1",
      tag: "retrom-core-g847a4d6b309b-r2",
      adapterAbi: "eka2l1-host-v1",
    }));
    const livenyan = sources.upstreamReleases.find((release: {id: string}) => release.id === "livenyan");
    expect(livenyan).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/livenyan",
      tag: "retrom-core-g7b898829e69c-r4",
      commit: "9db5f58a3f21b3d7f449ab4226ce8527b5082f80",
      adapterAbi: "livenyan-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "livenyan_bg.wasm",
        sha256: "64b413181d98916805bdaa6b22e07e7b0ab1910b09d95186d8105b482549cc46",
      })]),
    }));
    const unpublished = {id: "unreleased_fixture", repository: "https://github.com/retrom-project/test-core",
      upstreamCommit: "b".repeat(40), adapterAbi: "fixture-host-v1", assets: [
        {filename: "core.wasm", output: "runtime/unreleased_fixture/core.wasm", maxSizeBytes: 1024},
        {filename: "LICENSE", output: "licenses/unreleased_fixture/LICENSE", maxSizeBytes: 1024},
      ]};
    expect(validCoreDevelopmentInput(unpublished)).toBe(true);
    expect(() => assertFormalCoreSources({...sources, developmentInputs: [unpublished]}, {}, "v1.0.0"))
      .toThrow("FORMAL_RELEASE_DEVELOPMENT_CORE_FORBIDDEN");
    const cmvs = sources.upstreamReleases.find((release: {id: string}) => release.id === "cmvs");
    expect(cmvs).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/cmvs-rs",
      tag: "retrom-core-gdae2df5a4538-r3",
      commit: "1c0d69e94d91c2cbca988db56bbd64e7f5decf2e",
      adapterAbi: "cmvs-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "cmvs_bg.wasm",
        sha256: "ba6aa4d134e5dda0fd60beef20ebfd33fe77c4ef540b7c7c5400da583716a4ca",
      })]),
    }));
    const systemnnn = sources.upstreamReleases.find((release: {id: string}) => release.id === "systemnnn");
    expect(systemnnn).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/SystemNNN-Emberfall",
      tag: "retrom-core-0.8.1-r4",
      commit: "3c1ec0848611672ad31446ac81a8a2c9f0b02eff",
      adapterAbi: "systemnnn-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "systemnnn.wasm",
        sha256: "29ec9f0406abf7ead916b96c4e86969fe7f7cb3f7ae5ef6295ee4c99f9bb0a93",
      })]),
    }));
    for (const expected of [
      {
        id: "xsystem4", repository: "https://github.com/retrom-project/xsystem4",
        tag: "retrom-core-g4caecfd7a524-r4", commit: "dacea978e9a3c5b6a0c66b35a60ccf6dfe3ca523",
        adapterAbi: "xsystem4-host-v1", wasm: "xsystem4.wasm",
        wasmSha: "f6c2b4b8ec0b5fd1ff042ebf6e93dc3d5af4e758491297c4b33a1078d88995c5",
      },
      {
        id: "xsystem35", repository: "https://github.com/retrom-project/xsystem35-sdl2",
        tag: "retrom-core-g4cabebfdfe97-r6", commit: "b7d7b61fadab818e0e35888e2592d6b7621fb1fb",
        adapterAbi: "xsystem35-host-v1", wasm: "xsystem35.wasm",
        wasmSha: "0d39f4e1ac5ef8666a75aebb21ab92b5f4ee968fa5e36ad61d685ecfb0f1580b",
      },
      {
        id: "system3", repository: "https://github.com/retrom-project/system3-sdl2",
        tag: "retrom-core-gf29b13658a2b-r3", commit: "18135fe5adde35ef09ed59d82a010731422e5e8d",
        adapterAbi: "system3-host-v1", wasm: "system3.wasm",
        wasmSha: "965756387cd9636f748c8dcfa7eaf5c8eba8ab5c24c7de28d80be74ffe62c323",
      },
      {
        id: "rfvp", repository: "https://github.com/retrom-project/rfvp",
        tag: "retrom-core-g1f0c2795f26e-r5", commit: "57d6f240cc676858cf4f75feba98ea9516c6aa0f",
        adapterAbi: "rfvp-host-v1", wasm: "rfvp_bg.wasm",
        wasmSha: "2fb959be14b8be98d7f2912cb5c7b922cd9e97a74b0b70f4c39ba48c70035f84",
      },
      {
        id: "ai5", repository: "https://github.com/retrom-project/ai5-sdl2",
        tag: "retrom-core-gad7a703f1c9f-r5", commit: "fbbffe23aa14bd36ed85aafd26142a2fe90322d8",
        adapterAbi: "ai5-host-v1", wasm: "ai5.wasm",
        wasmSha: "fc256a939e8fcef58d7ec6e8dc18fcdf6d1738eeddf06be03945b5f406a2a215",
      },
      {
        id: "love", repository: "https://github.com/retrom-project/love",
        tag: "retrom-core-11.5-r2", commit: "b69bfa3ac8887f85b152b6f41d25a7ab5d95c60f",
        adapterAbi: "love-host-v1", wasm: "love.wasm",
        wasmSha: "74435e4f80a2b0476b2f6adbe670caa9d288df7eb4cbd77565e6a2c83902db78",
      },
      {
        id: "love12", repository: "https://github.com/retrom-project/love",
        tag: "retrom-core-12.0-r1", commit: "f5be04c2a1e29ef76d33fab00118b6dce0526ffe",
        adapterAbi: "love-host-v1", wasm: "love.wasm",
        wasmSha: "eb9b8c62b0f0b7e14c4798cfdf3ac22313b98d76e313232b3c62ee2ca792d8a6",
      },
      {
        id: "openshiina", repository: "https://github.com/retrom-project/OpenShiina",
        tag: "retrom-core-0.9.1.1-r4", commit: "f1953ee7975e3e37f995ac0135370e50097d8108",
        adapterAbi: "openshiina-host-v1", wasm: "openshiina.wasm",
        wasmSha: "4c7e7fc6957f46e355a177137caffa77a869673a2d6d0389d99476468fa19ecb",
      },
    ]) {
      const release = sources.upstreamReleases.find((entry: {id: string}) => entry.id === expected.id);
      expect(release).toEqual(expect.objectContaining({
        repository: expected.repository,
        tag: expected.tag,
        commit: expected.commit,
        adapterAbi: expected.adapterAbi,
        assets: expect.arrayContaining([expect.objectContaining({
          filename: expected.wasm,
          sha256: expected.wasmSha,
        })]),
      }));
    }
    const renpyWeb = sources.upstreamReleases.find((release: {id: string}) => release.id === "renpy_web");
    expect(renpyWeb).toEqual(expect.objectContaining({
      sourceKind: "original",
      repository: "https://github.com/retrom-project/renpy-web",
      tag: "v0.6.1",
      commit: "45de95537ce3331841ce6ad1b5de8ba35084a6dc",
      adapterAbi: "renpy-web-v1",
      metadataFilename: "renpy-web-release.json",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "renpy-web.tar.gz",
        sha256: "83d1661fd21c1290c74fc73320033b45c5d631d938c54865aa9c079ca8193793",
      })]),
    }));
    const yuris = sources.upstreamReleases.find((release: {id: string}) => release.id === "yuris");
    expect(yuris).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/yuris-kernel",
      tag: "retrom-core-v0.5.9-r6",
      commit: "9dfe9701706a02d999057b9e70f29ec6193bd72d",
      adapterAbi: "yuris-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "yuris_bg.wasm",
        sha256: "35e6c7d81e11cc77cf5e0e956a9f3e602f1dc5e216800d3911a59e1c67970a4d",
      })]),
    }));
    const artemis = sources.upstreamReleases.find((release: {id: string}) => release.id === "artemis");
    expect(artemis).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/art3m1s-core",
      tag: "retrom-core-g9c5670d45e99-r6",
      commit: "f7fee7fe937495b01226059f01d61fe8b33dcd54",
      adapterAbi: "artemis-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "artemis.wasm",
        sha256: "717f607b69644b3bf597ad7a209c474a39e3888b85d50d5ff9bd260e92a57e0a",
      })]),
    }));
    const catsystem2 = sources.upstreamReleases.find((release: {id: string}) => release.id === "catsystem2_web");
    expect(catsystem2).toEqual(expect.objectContaining({
      sourceKind: "original",
      repository: "https://github.com/retrom-project/catsystem2-web",
      tag: "v0.17.1",
      commit: "6a2473f5c8621d8cf5982bb8ccefd1fb149e5a83",
      adapterAbi: "catsystem2-web-standalone",
      metadataFilename: "catsystem2-web-release.json",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "catsystem2-web.tar.gz",
        sha256: "a1e95842d3a53ac81d9d3347c8482c37889105b4bac3679ebe1134d026c5c07c",
      })]),
    }));
    const ethornell = sources.upstreamReleases.find((release: {id: string}) => release.id === "ethornell");
    expect(ethornell).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/ethornell-rs", tag: "retrom-core-gf789215aec81-r10",
      commit: "78ea2e0e36767661628203fcb15909c13a514441", adapterAbi: "ethornell-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({filename: "ethornell_bg.wasm",
        sha256: "5bfa19184895ffa77846f7241cfcf268423692eb62410ccc4ce0d541607ff4c3"})]),
    }));
    expect(sources.upstreamReleases).toContainEqual(expect.objectContaining({
      id: "butterscotch", repository: "https://github.com/retrom-project/Butterscotch",
      upstreamCommit: "0c94bfb05e3cb4b8946a38f8085747035dd37f94", adapterAbi: "butterscotch-native-save-v1",
      tag: "retrom-core-g0c94bfb05e3c-r1",
    }));
    const siglus = sources.upstreamReleases.find((release: {id: string}) => release.id === "siglus");
    expect(siglus).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/siglus_rs", tag: "retrom-core-g88f9cee3c650-r7",
      commit: "00a871b9b35b0a01c976fcb2c653c67db7c30963", adapterAbi: "siglus-host-v1",
      assets: expect.arrayContaining([
        expect.objectContaining({
          filename: "siglus.mjs",
          sha256: "617e30d422ac7faec9694e14d1e531bc8ed412cf8dcd75a2bde06050e74e0750",
        }),
        expect.objectContaining({
          filename: "siglus_bg.wasm",
          sha256: "3ecd09acb5a79453524e7590faff734d1dc8d7fc905e37b0079d1bb1d5fcc4a9",
        }),
      ]),
    }));
    const candidate = {id: siglus.id, repository: siglus.repository, upstreamCommit: siglus.upstreamCommit,
      adapterAbi: siglus.adapterAbi, assets: siglus.assets.map(
        ({filename, output, maxSizeBytes}: {filename: string; output: string; maxSizeBytes: number}) => ({filename, output, maxSizeBytes}))};
    expect(validCoreDevelopmentInput(candidate)).toBe(true);
    expect(() => assertScummvmCandidateMode([candidate], false, false)).toThrow("UNPUBLISHED_CORE_INPUT");
    expect(() => assertScummvmCandidateMode([candidate], true, true)).toThrow("UNPUBLISHED_CORE_INPUT");
    expect(sources.upstreamReleases).toContainEqual(expect.objectContaining({
      id: "onsyuri", adapterAbi: "ons-content-io-v1", repository: "https://github.com/retrom-project/OnscripterYuri",
      tag: "retrom-core-0.7.7beta-r14", commit: "db16a433ae5e19ca7c1e4afca5b81276947758e8",
      assets: expect.arrayContaining([
        expect.objectContaining({
          filename: "onsyuri.wasm", sha256: "472929176fc5dd9e78c0cb2980f1a22bee9b16e56c8441dbbbf0623f30e46459",
        }),
        expect.objectContaining({
          filename: "cjk-font.otf", sha256: "faa6c9df652116dde789d351359f3d7e5d2285a2b2a1f04a2d7244df706d5ea9",
        }),
      ]),
    }));
    expect(await readdir(join(root, "scripts"))).not.toEqual(expect.arrayContaining([
      "build-kirikiri-core.sh", "build-ons-core.sh",
    ]));
    const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    expect(Object.keys(packageJson.scripts)).not.toEqual(expect.arrayContaining([
      "core:kirikiri:build", "core:ons:build",
    ]));
    for (const workflow of ["quality.yml", "release.yml"]) {
      const contents = await readFile(join(root, ".github/workflows", workflow), "utf8");
      expect(contents).not.toMatch(/core:(?:ons|kirikiri)|build-(?:ons|kirikiri)-core/u);
    }
    const quality = await readFile(join(root, ".github/workflows/quality.yml"), "utf8");
    expect(quality).toContain("npm run release:build");
    expect(quality).not.toContain("RETROM_CORE_CANDIDATE_BASE_URL");
    expect(quality).not.toContain("prepare-core-candidates.mjs");
    expect(quality).toContain('RETROM_PFB_CANDIDATE_BUILD: "1"');
    expect(quality).toContain("RETROM_PROVIDER_BUILD_MODE: candidate");
    expect(quality).toContain("GITHUB_REF_TYPE: tag");
    expect(quality).toContain("GITHUB_REF_NAME: v0.0.0-rc.1");
    const releaseWorkflow = await readFile(join(root, ".github/workflows/release.yml"), "utf8");
    expect(releaseWorkflow).toContain('git fetch origin "refs/tags/$GITHUB_REF_NAME:$remote_tag_ref"');
    expect(releaseWorkflow).toContain('git cat-file -t "$remote_tag_ref"');
    expect(releaseWorkflow).toContain('git rev-list -n 1 "$remote_tag_ref"');
    expect(releaseWorkflow).toContain("RETROM_PROVIDER_BUILD_MODE: release");
    expect(releaseWorkflow).toContain("node scripts/check-distribution.mjs --assets");
    expect(releaseWorkflow).toContain("${#assets[@]} != 4");
    const instructions = await readFile(join(root, "AGENTS.md"), "utf8");
    expect(instructions).toContain("不得编译第三方核心");
    expect(instructions).toContain("只引用固定 fork tag/commit");
  });
});

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {return sourceFiles(path);}
    return extname(entry.name) === ".ts" && !entry.name.endsWith(".test.ts") ? [path] : [];
  }));
  return paths.flat();
}
