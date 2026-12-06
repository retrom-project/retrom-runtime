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
      "ai5", "apple2-apple2js", "artemis", "avg32", "bbc-jsbeeb", "bgi", "butterscotch-gamemaker", "catsystem2", "cmvs", "fake08", "flash-ruffle", "fvp", "gbe-pokemini", "j2me", "kirikiri2-kag", "love2d", "mame-apple2", "mame-apple2e", "mame-arcade", "mame-atom", "mame-coleco", "mame-pv1000", "mame-sg1000", "msx-webmsx", "np2kai-pc98", "nxengine", "onscripter-yuri", "openbor", "play-ps2", "ppsspp", "px68k", "reallive", "renpy", "rpgmaker-2000", "rpgmaker-2003",
      "rpgmaker-mv", "rpgmaker-mz", "rpgmaker-vx", "rpgmaker-vx-ace", "rpgmaker-xp", "samcoupe", "scummvm", "shiina", "siglus", "softpal", "system3", "systemnnn", "tic80", "tyranoscript", "wasm4", "xsystem35", "xsystem4", "yuris",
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
      "ai5-web", "apple2js-web", "artemis-web", "avg32-web", "butterscotch-web", "catsystem2-web", "cmvs-web", "easyrpg-web", "ethornell-web", "fake08-web", "gbe-pokemini-web", "j2me-minijvm-web", "jsbeeb-web", "kirikiri2-web", "love-web", "mame-dylink", "mkxp-libretro-web", "native-web", "np2kai-web", "nxengine-web", "ons-yuri-web", "openbor-web", "openshiina-web",
      "play-web", "ppsspp-web", "px68k-web", "reallive-web", "renpy-web", "rfvp-web", "ruffle-web", "samcoupe-web", "scummvm-web", "siglus-web", "softpal-web", "system3-web", "systemnnn-web", "tic80-web", "tyranoscript-web", "wasm4-web", "webmsx-web", "xsystem35-web", "xsystem4-web", "yuris-web",
    ]);
    expect(retromRuntimeProviderDefinition.adapters.map((adapter) => adapter.abi).sort()).toEqual([
      "ai5-host-v1", "apple2js-web-v1", "artemis-host-v1", "butterscotch-native-save-v1", "catsystem2-web-standalone", "cmvs-host-v1", "easyrpg-save", "ethornell-host-v1", "fake08-state-v1", "gbe-pokemini-host-v1", "j2me-rms", "jsbeeb-web-v1", "kirikiri-content-io-v1", "love-host-v1", "mkxp-content-io-v1",
      "native-save", "np2kai-host-v1", "nxengine-host-v1", "ons-content-io-v1", "openbor-host-v1", "openshiina-host-v1", "play-host-v3", "ppsspp-host-v4", "px68k-host-v1", "renpy-web-v1", "retrom-mame-dylink-v1", "rfvp-host-v1", "ruffle-host-v1", "samcoupe-web-v1", "scummvm-host-v1", "siglus-host-v1", "siglus-host-v1", "siglus-host-v1", "softpal-host-v1", "system3-host-v1", "systemnnn-host-v1", "tic80-pmem-v1", "tyranoscript-snapshot-v1", "wasm4-state-v1", "webmsx-host-v1", "xsystem35-host-v1", "xsystem4-host-v1", "yuris-host-v1",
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
    expect(releaseIds).toEqual(["ai5", "apple2js", "artemis", "butterscotch", "catsystem2_web", "cmvs", "easyrpg", "ethornell", "fake08", "gbe_plus", "j2me", "jsbeeb", "kirikiri2", "love", "love12", "mame", "mkxp", "np2kai", "nxengine", "onsyuri", "openbor", "openshiina", "play", "ppsspp", "px68k", "renpy_web", "rfvp", "ruffle", "samcoupeweb", "scummvm", "siglus", "softpal", "system3", "systemnnn", "tic80", "tyranoscript", "wasm4", "webmsx", "xsystem35", "xsystem4", "yuris"]);
    expect(sources.upstreamReleases).toContainEqual(expect.objectContaining({
      id: "apple2js", tag: "retrom-core-gee0aed25f73c-r1", adapterAbi: "apple2js-web-v1",
    }));
    expect(sources.developmentInputs).toEqual([]);
    expect(() => assertFormalCoreSources(sources, {}, "v1.0.0")).not.toThrow();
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
      tag: "retrom-core-gdae2df5a4538-r1",
      commit: "4e879036e7b4c889f070b94d330d67631bfa6892",
      adapterAbi: "cmvs-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "cmvs_bg.wasm",
        sha256: "865660f2004754f2ebad4a30b2c4dae279869aacd0d9a86b16091af453a0895e",
      })]),
    }));
    const systemnnn = sources.upstreamReleases.find((release: {id: string}) => release.id === "systemnnn");
    expect(systemnnn).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/SystemNNN-Emberfall",
      tag: "retrom-core-0.8.1-r1",
      commit: "15cf68e72f682ef0b76d2a20e1b36ca811f187b1",
      adapterAbi: "systemnnn-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "systemnnn.wasm",
        sha256: "f58b23de4c497725b4e38191af1f61ddc170697c709f37b7126a84228ab0802d",
      })]),
    }));
    for (const expected of [
      {
        id: "xsystem4", repository: "https://github.com/retrom-project/xsystem4",
        tag: "retrom-core-g4caecfd7a524-r1", commit: "69b71b9c1818e63e5926af2e0354a461e999609e",
        adapterAbi: "xsystem4-host-v1", wasm: "xsystem4.wasm",
        wasmSha: "ea678e06fa0fdcdc9dc5630ab487f55b6073b3e8e5b84cde87dc341c29884e8a",
      },
      {
        id: "xsystem35", repository: "https://github.com/retrom-project/xsystem35-sdl2",
        tag: "retrom-core-g4cabebfdfe97-r1", commit: "d34f66853fe2c2c7516f4e73e6dfb04d125bdafb",
        adapterAbi: "xsystem35-host-v1", wasm: "xsystem35.wasm",
        wasmSha: "d052d3ec07157e2f4a697eb79c9b6dd6f46b51cd61e8c6dfb691a1aa67ec877c",
      },
      {
        id: "system3", repository: "https://github.com/retrom-project/system3-sdl2",
        tag: "retrom-core-gf29b13658a2b-r1", commit: "23c243a78d129ed18414a1f812775a1f2967ee49",
        adapterAbi: "system3-host-v1", wasm: "system3.wasm",
        wasmSha: "62cca6c9b98d7d51a5412d1d5de737255330b80084c080c05fb1a9ab89dddff6",
      },
      {
        id: "rfvp", repository: "https://github.com/retrom-project/rfvp",
        tag: "retrom-core-g1f0c2795f26e-r1", commit: "fdf64e02e2d7ba2dc298b490c58664eaccd73ffd",
        adapterAbi: "rfvp-host-v1", wasm: "rfvp_bg.wasm",
        wasmSha: "fa7ccf0eddbd13cafd1ac97b8fe0a72573c3770299c4522c02cc4b6e7229deda",
      },
      {
        id: "ai5", repository: "https://github.com/retrom-project/ai5-sdl2",
        tag: "retrom-core-gad7a703f1c9f-r1", commit: "1d17c85c8f48337c1247936522367056485790b3",
        adapterAbi: "ai5-host-v1", wasm: "ai5.wasm",
        wasmSha: "7cdec93bc15858bb8e775a17cac6fe0337e7e5b1bc5ab2ac72d6ff2529d4604d",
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
        tag: "retrom-core-0.9.1.1-r2", commit: "d1fc8fdfcca2ccf639d537b87cea1102a50daf13",
        adapterAbi: "openshiina-host-v1", wasm: "openshiina.wasm",
        wasmSha: "43fda2e6f08949a051ae22753cbc36160bc2639affc59850fa21c3ed44f689a8",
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
      tag: "v0.1.0",
      commit: "8330277a43ec4e57cd8a273648dc6c1f8ebf04d5",
      adapterAbi: "renpy-web-v1",
      metadataFilename: "renpy-web-release.json",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "renpy-web.tar.gz",
        sha256: "588d895ea506353cf83f0e971a1e20ce25b5a4ea57281437ca95b961e1d9df43",
      })]),
    }));
    const yuris = sources.upstreamReleases.find((release: {id: string}) => release.id === "yuris");
    expect(yuris).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/yuris-kernel",
      tag: "retrom-core-v0.5.9-r1",
      commit: "6d68696337310fab9a69ce5ad2bfb88290197989",
      adapterAbi: "yuris-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "yuris_bg.wasm",
        sha256: "2e5acb125ed538d348ef2b33eb5f6f51b354390aca3f00198c012d98a31b3cdd",
      })]),
    }));
    const artemis = sources.upstreamReleases.find((release: {id: string}) => release.id === "artemis");
    expect(artemis).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/art3m1s-core",
      tag: "retrom-core-g9c5670d45e99-r1",
      commit: "49696650b26f8132dc3e9f6e199dc781ccf3e1ce",
      adapterAbi: "artemis-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "artemis.wasm",
        sha256: "465fc3320a8aebec91b7a78a153452aa5cd41c9ed33ebf4dd3428b0fbd57f6e8",
      })]),
    }));
    const catsystem2 = sources.upstreamReleases.find((release: {id: string}) => release.id === "catsystem2_web");
    expect(catsystem2).toEqual(expect.objectContaining({
      sourceKind: "original",
      repository: "https://github.com/retrom-project/catsystem2-web",
      tag: "v0.6.0",
      commit: "8965b1019f28ab7a578777361f00e7efd7ba9ef1",
      adapterAbi: "catsystem2-web-standalone",
      metadataFilename: "catsystem2-web-release.json",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "catsystem2-web.tar.gz",
        sha256: "ae2f4095397105baff81c4aa5619aeca8ff7947515b2a92adea119d19e5d0654",
      })]),
    }));
    const ethornell = sources.upstreamReleases.find((release: {id: string}) => release.id === "ethornell");
    expect(ethornell).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/ethornell-rs", tag: "retrom-core-gf789215aec81-r1",
      commit: "6367c9a600bb1ca65a5e2ded2569bb4d712c8cd3", adapterAbi: "ethornell-host-v1",
      assets: expect.arrayContaining([expect.objectContaining({filename: "ethornell_bg.wasm",
        sha256: "bb29efcc07cf96ccc50cafc18d5863c5aded0acabe6b689c31d8c083065fc75a"})]),
    }));
    expect(sources.upstreamReleases).toContainEqual(expect.objectContaining({
      id: "butterscotch", repository: "https://github.com/retrom-project/Butterscotch",
      upstreamCommit: "0c94bfb05e3cb4b8946a38f8085747035dd37f94", adapterAbi: "butterscotch-native-save-v1",
      tag: "retrom-core-g0c94bfb05e3c-r1",
    }));
    const siglus = sources.upstreamReleases.find((release: {id: string}) => release.id === "siglus");
    expect(siglus).toEqual(expect.objectContaining({
      repository: "https://github.com/retrom-project/siglus_rs", tag: "retrom-core-g88f9cee3c650-r2",
      commit: "0416191c25b4c9621967fa4cce302b4ed364c70b", adapterAbi: "siglus-host-v1",
      assets: expect.arrayContaining([
        expect.objectContaining({
          filename: "siglus.mjs",
          sha256: "f10c0661148c72c4d7450f0dae69abfe87b22457f2873699c3ea9c7ec3e31d20",
        }),
        expect.objectContaining({
          filename: "siglus_bg.wasm",
          sha256: "063332a57f3e864af54933ce9cc17ac211a8ddb6147cc1223bc34d092376d12b",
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
      tag: "retrom-core-0.7.7beta-r10", commit: "f414c6ff732821b5a9208a1f562effadf377e9e4",
      assets: expect.arrayContaining([expect.objectContaining({
        filename: "onsyuri.wasm", sha256: "e0ec0831150b3954058a25b0bb930bfb4572b44de945a1f3bc65dd7b86a7cc6c",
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
