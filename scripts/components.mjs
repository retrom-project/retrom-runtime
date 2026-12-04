import {readFile, mkdir, writeFile} from "node:fs/promises";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {buildDistribution, distributionInputs} from "./build-distribution.mjs";
import {checkDistribution} from "./check-distribution.mjs";
import {validateComponentIndex, canonicalJson, compareUtf8, jsonBytes} from "./component-index.mjs";
import {buildNativeComponentInventory} from "./native-component-index.mjs";
import {buildEmulatorJsComponentInventory} from "./emulatorjs-component-index.mjs";
import {checkEmulatorJsProviderInput, currentInput} from "./emulatorjs-provider-input.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const action = process.argv[2];
if (!["check", "update", "verify"].includes(action)) {throw new Error("COMPONENT_ACTION_REQUIRED");}
const inputs = await distributionInputs(root);
const path = join(root, "components/lock.json");
if (action === "check") {
  const index = validateComponentIndex(JSON.parse(await readFile(path, "utf8")));
  if (canonicalJson(index.inputs) !== canonicalJson(inputs.digests)) {throw new Error("COMPONENT_INDEX_STALE");}
  console.log("components-check: ok (fixed sources, file closure and input identities)");
} else {
  const buildRoot = join(root, "release/providers");
  const build = JSON.parse(await readFile(join(buildRoot, "provider-build.json"), "utf8"));
  const roots = Object.fromEntries(build.providers.map(provider => [provider.providerId, join(buildRoot, provider.bundleDirectory)]));
  const emulatorInput = await currentInput();
  await checkEmulatorJsProviderInput(emulatorInput);
  if ((inputs.sources.developmentInputs ?? []).length || (inputs.catalog.developmentForks ?? []).length ||
      (inputs.catalog.developmentCores ?? []).length || process.env.RETROM_RUNTIME_DEV_RELEASE_OVERRIDES) {
    throw new Error("COMPONENT_INDEX_UNPUBLISHED_CORE_FORBIDDEN");
  }
  const native = await buildNativeComponentInventory({repositoryRoot: root, stageRoot: join(root, "release/stage"),
      bundleRoot: roots["retrom-runtime"]});
  const emulatorjs = await buildEmulatorJsComponentInventory({repositoryRoot: root, inputRoot: emulatorInput.outputRoot,
      bundleRoot: roots.emulatorjs, catalog: inputs.catalog});
  const index = validateComponentIndex({schemaVersion: 1, inputs: inputs.digests,
      artifacts: [...native.artifacts, ...emulatorjs.artifacts].sort((a, b) => compareUtf8(a.id, b.id)),
      providers: [{providerId: "emulatorjs", files: emulatorjs.files}, {providerId: "retrom-runtime", files: native.files}]});
  if (action === "update") {
    await mkdir(dirname(path), {recursive: true});
    await writeFile(path, jsonBytes(index));
    console.log(`components-update: ${index.artifacts.length} artifacts, ${index.providers.reduce((n, p) => n + p.files.length, 0)} external files`);
  } else {
    const checked = validateComponentIndex(JSON.parse(await readFile(path, "utf8")));
    if (canonicalJson(checked) !== canonicalJson(index)) {throw new Error("COMPONENT_INDEX_MATERIALIZATION_MISMATCH");}
    await buildDistribution();
    await checkDistribution({materializedRoots: roots});
    console.log("components-verify: full materialization equals index-derived files, client, fingerprints and bundle identities");
  }
}
