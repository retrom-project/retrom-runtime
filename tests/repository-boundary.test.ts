import {assertFormalCoreSources} from "../scripts/release-source-policy.mjs";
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
      "ai5", "apple2-apple2js", "artemis", "avg32", "bbc-jsbeeb", "bgi", "butterscotch-gamemaker", "catsystem2", "cmvs", "eka2l1", "fake08", "flash-ruffle", "fvp", "gbe-pokemini", "j2me", "kirikiri2-kag", "livemaker", "love2d", "mame-apple2", "mame-apple2e", "mame-arcade", "mame-atom", "mame-coleco", "mame-pv1000", "mame-sg1000", "msx-webmsx", "np2kai-pc98", "nxengine", "onscripter-yuri", "openbor", "play-ps2", "ppsspp", "px68k", "reallive", "renpy", "rpgmaker-2000", "rpgmaker-2003",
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
      "ai5-web", "apple2js-web", "artemis-web", "avg32-web", "butterscotch-web", "catsystem2-web", "cmvs-web", "easyrpg-web", "eka2l1-web", "ethornell-web", "fake08-web", "gbe-pokemini-web", "j2me-minijvm-web", "jsbeeb-web", "kirikiri2-web", "livenyan-web", "love-web", "mame-dylink", "mkxp-libretro-web", "native-web", "np2kai-web", "nxengine-web", "ons-yuri-web", "openbor-web", "openshiina-web",
      "play-web", "ppsspp-web", "px68k-web", "reallive-web", "renpy-web", "rfvp-web", "ruffle-web", "samcoupe-web", "scummvm-web", "siglus-web", "softpal-web", "system3-web", "systemnnn-web", "tic80-web", "tyranoscript-web", "vmrp-web", "wasm4-web", "webmsx-web", "wolf-web", "xsystem35-web", "xsystem4-web", "yuris-web",
    ]);
    expect(retromRuntimeProviderDefinition.adapters.map((adapter) => adapter.abi).sort()).toEqual([
      "ai5-host-v1", "apple2js-web-v1", "artemis-host-v1", "butterscotch-native-save-v1", "catsystem2-web-standalone", "cmvs-host-v1", "easyrpg-save", "eka2l1-host-v1", "ethornell-host-v1", "fake08-state-v1", "gbe-pokemini-host-v1", "j2me-rms", "jsbeeb-web-v1", "kirikiri-content-io-v1", "livenyan-host-v1", "love-host-v1", "mkxp-content-io-v1",
      "native-save", "np2kai-host-v1", "nxengine-host-v1", "ons-content-io-v1", "openbor-host-v1", "openshiina-host-v1", "play-host-v3", "ppsspp-host-v4", "px68k-host-v1", "renpy-web-v1", "retrom-mame-dylink-v1", "rfvp-host-v1", "ruffle-host-v1", "samcoupe-web-v1", "scummvm-host-v1", "siglus-host-v1", "siglus-host-v1", "siglus-host-v1", "softpal-host-v1", "system3-host-v1", "systemnnn-host-v1", "tic80-pmem-v1", "tyranoscript-snapshot-v1", "vmrp-host-v1", "wasm4-state-v1", "webmsx-host-v1", "wolf-host-v1", "xsystem35-host-v1", "xsystem4-host-v1", "yuris-host-v1",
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
    expect(releaseIds).toEqual(["ai5", "apple2js", "artemis", "butterscotch", "catsystem2_web", "cmvs", "easyrpg", "eka2l1", "ethornell", "fake08", "gbe_plus", "j2me", "jsbeeb", "kirikiri2", "livenyan", "love", "love12", "mame", "mkxp", "np2kai", "nxengine", "onsyuri", "openbor", "openshiina", "play", "ppsspp", "px68k", "renpy_web", "rfvp", "ruffle", "samcoupeweb", "scummvm", "siglus", "softpal", "system3", "systemnnn", "tic80", "tyranoscript", "vmrp", "wasm4", "webmsx", "wolf_web", "xsystem35", "xsystem4", "yuris"]);
    expect(sources.upstreamReleases).toContainEqual(expect.objectContaining({
      id: "apple2js", tag: "retrom-core-gee0aed25f73c-r1", adapterAbi: "apple2js-web-v1",
    }));
    expect(sources.developmentInputs).toEqual([]);
    expect(() => assertFormalCoreSources(sources, {}, "v1.0.0")).not.toThrow();
    const eka2l1 = sources.upstreamReleases.find((release: {id: string}) => release.id === "eka2l1");
    expect(eka2l1).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/EKA2L1",
      tag: "retrom-core-g847a4d6b309b-r1",
      adapterAbi: "eka2l1-host-v1",
    }));
    const livenyan = sources.upstreamReleases.find((release: {id: string}) => release.id === "livenyan");
    expect(livenyan).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/livenyan",
      tag: "retrom-core-g7b898829e69c-r1",
      commit: "7800201545e9f500ccc08c4cb7f8fec0731e5a63",
      adapterAbi: "livenyan-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "livenyan_bg.wasm",
        sha256: "96fe6b6876d51de20bcc298ac109c99724ac90d7605573dd27c791758cd506a4",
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
      tag: "retrom-core-gdae2df5a4538-r2",
      commit: "b9a18b8cd45c743834fe95f4d3da264ab9339ed0",
      adapterAbi: "cmvs-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "cmvs_bg.wasm",
        sha256: "cfa0af14f3e73218231457b7983d9a2e8fe7ab3846dbb6f5b03d2681bd2181ea",
      })]),
    }));
    const systemnnn = sources.upstreamReleases.find((release: {id: string}) => release.id === "systemnnn");
    expect(systemnnn).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/SystemNNN-Emberfall",
      tag: "retrom-core-0.8.1-r2",
      commit: "b2292f18b80f68fa629ab928b63b2a2f2b5690f6",
      adapterAbi: "systemnnn-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "systemnnn.wasm",
        sha256: "e162c5c97f489469c5c8ce9e3579074caddc58fe2b60f154a95f58a31b87d054",
      })]),
    }));
    for (const expected of [
      {
        id: "xsystem4", repository: "https://github.com/retrom-project/xsystem4",
        tag: "retrom-core-g4caecfd7a524-r2", commit: "09da1e2064cd0cec863198eb681ab6d7ddd67ece",
        adapterAbi: "xsystem4-host-v1", wasm: "xsystem4.wasm",
        wasmSha: "cbb2935c37f715a2f1d88a3e5cdbd0b1698607f3776d8fdd0d64d23ee406442d",
      },
      {
        id: "xsystem35", repository: "https://github.com/retrom-project/xsystem35-sdl2",
        tag: "retrom-core-g4cabebfdfe97-r2", commit: "e0e1cca19e7434ae624dc28aa955cef5a02c35dd",
        adapterAbi: "xsystem35-host-v1", wasm: "xsystem35.wasm",
        wasmSha: "9f1413defb2f554a1337085a9b53fe5e2aa2148deabbab51daf26770d6b1cea8",
      },
      {
        id: "system3", repository: "https://github.com/retrom-project/system3-sdl2",
        tag: "retrom-core-gf29b13658a2b-r1", commit: "23c243a78d129ed18414a1f812775a1f2967ee49",
        adapterAbi: "system3-host-v1", wasm: "system3.wasm",
        wasmSha: "62cca6c9b98d7d51a5412d1d5de737255330b80084c080c05fb1a9ab89dddff6",
      },
      {
        id: "rfvp", repository: "https://github.com/retrom-project/rfvp",
        tag: "retrom-core-g1f0c2795f26e-r2", commit: "589169f38d194d1bebd2bc0bb5dcc76445a1900c",
        adapterAbi: "rfvp-host-v1", wasm: "rfvp_bg.wasm",
        wasmSha: "804fffd256bc4f082a50317b68932afc5d55f0875c82009f108200451154c6a6",
      },
      {
        id: "ai5", repository: "https://github.com/retrom-project/ai5-sdl2",
        tag: "retrom-core-gad7a703f1c9f-r3", commit: "2bf36fbd3d6441ac7614e8de67d72f54789a55bd",
        adapterAbi: "ai5-host-v1", wasm: "ai5.wasm",
        wasmSha: "913a1ed7420adc9ee50ed7982e575ece8b19ab2e0c246d05e2e220377e1bc1a8",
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
        tag: "retrom-core-0.9.1.1-r3", commit: "105b3ab02eadb462c99a9ac53c5533f9039212d5",
        adapterAbi: "openshiina-host-v1", wasm: "openshiina.wasm",
        wasmSha: "2390f70d33ed29a9ee9c8034a0af7eb3ff3be374495be6f6b12e2a8eea9203ae",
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
      tag: "v0.2.0",
      commit: "a7557466f18058b8b3926514ed1e24f96fc315c5",
      adapterAbi: "renpy-web-v1",
      metadataFilename: "renpy-web-release.json",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "renpy-web.tar.gz",
        sha256: "2d0406781c13d7674f0aa4f20c4f533cc4e9a349816cdb1db6af68d95ba2a668",
      })]),
    }));
    const yuris = sources.upstreamReleases.find((release: {id: string}) => release.id === "yuris");
    expect(yuris).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/yuris-kernel",
      tag: "retrom-core-v0.5.9-r3",
      commit: "0097e47527982b0342a3875d6d19a08225a00bae",
      adapterAbi: "yuris-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "yuris_bg.wasm",
        sha256: "8b5585c77321f60c0031f9a9f391d9f705aea237b015adaa3fb7e694c7bc0af8",
      })]),
    }));
    const artemis = sources.upstreamReleases.find((release: {id: string}) => release.id === "artemis");
    expect(artemis).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/art3m1s-core",
      tag: "retrom-core-g9c5670d45e99-r4",
      commit: "ada69f431690b4c80e7ce82dbcdf6f94e8d1314d",
      adapterAbi: "artemis-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "artemis.wasm",
        sha256: "7bc1ed9cca0de5fa45eb9a9feb6ab911982e169d23bcb1f1cc3228f9d7fe4697",
      })]),
    }));
    const catsystem2 = sources.upstreamReleases.find((release: {id: string}) => release.id === "catsystem2_web");
    expect(catsystem2).toEqual(expect.objectContaining({
      sourceKind: "original",
      repository: "https://github.com/retrom-project/catsystem2-web",
      tag: "v0.12.1",
      commit: "7683c8858ca81e523a87169622fae3aefc49d02f",
      adapterAbi: "catsystem2-web-standalone",
      metadataFilename: "catsystem2-web-release.json",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "catsystem2-web.tar.gz",
        sha256: "38500a6414fbb405807d0f9e73d5de2b3bc67177e8d67a2c013171f29a71071c",
      })]),
    }));
    const ethornell = sources.upstreamReleases.find((release: {id: string}) => release.id === "ethornell");
    expect(ethornell).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/ethornell-rs", tag: "retrom-core-gf789215aec81-r7",
      commit: "5f40825e53d8129c1ee78781cbfb4c49b2f10da0", adapterAbi: "ethornell-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({filename: "ethornell_bg.wasm",
        sha256: "42d8b82dd56de2b183eb3ea1388dc475cfc225910ebc90521094a04d7f7a7c13"})]),
    }));
    expect(sources.upstreamReleases).toContainEqual(expect.objectContaining({
      id: "butterscotch", repository: "https://github.com/retrom-project/Butterscotch",
      upstreamCommit: "0c94bfb05e3cb4b8946a38f8085747035dd37f94", adapterAbi: "butterscotch-native-save-v1",
      tag: "retrom-core-g0c94bfb05e3c-r1",
    }));
    const siglus = sources.upstreamReleases.find((release: {id: string}) => release.id === "siglus");
    expect(siglus).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/siglus_rs", tag: "retrom-core-g88f9cee3c650-r4",
      commit: "8e07e26d3dc313828df0e7c5b434b75320bcf173", adapterAbi: "siglus-host-v1",
      assets: expect.arrayContaining([
        expect.objectContaining({
          filename: "siglus.mjs",
          sha256: "732df9824a63621a381d22cef7372b6f408ea1005aabab705cac1fd3cca1f148",
        }),
        expect.objectContaining({
          filename: "siglus_bg.wasm",
          sha256: "7de715e1f2531c30f81cfb404bc3e52b60caa5f7628005ee39a095dc188e704a",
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
      tag: "retrom-core-0.7.7beta-r11", commit: "b790b6964d3c7731399d91412a71a106c6ce633d",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "onsyuri.wasm", sha256: "13987e242dab06b35bf6049dce5e331fc756e16464ed538e3ba3b1cf28856852",
      })]),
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
