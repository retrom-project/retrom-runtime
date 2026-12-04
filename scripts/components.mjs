import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {buildDistribution, distributionInputs} from "./build-distribution.mjs";
import {checkDistribution} from "./check-distribution.mjs";
import {validateComponentIndex, canonicalJson} from "./component-index.mjs";
import {captureComponentIndex, updateComponentDependencies} from "./component-update.mjs";
import {loadComponentReferenceBuild} from "./component-references.mjs";
import {checkEmulatorJsProviderInput, currentInput} from "./emulatorjs-provider-input.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const action = process.argv[2];
if (!["check", "update", "verify"].includes(action)) {throw new Error("COMPONENT_ACTION_REQUIRED");}
// components:update's npm entry compiles the current catalogs before this process imports them.
const inputs = await distributionInputs(root);
const path = join(root, "components/lock.json");
if (action === "check") {
  const index = validateComponentIndex(JSON.parse(await readFile(path, "utf8")));
  if (canonicalJson(index.inputs) !== canonicalJson(inputs.digests)) {throw new Error("COMPONENT_INDEX_STALE");}
  await loadComponentReferenceBuild({repositoryRoot: root, index, ...inputs});
  console.log("components-check: ok (fixed sources, file closure and input identities)");
} else if (action === "update") {
  const {index, references} = await updateComponentDependencies({repositoryRoot: root});
  console.log(`components-update: ${references.length} core descriptions, ${index.artifacts.length} artifacts; final Providers and distribution verified`);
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
  const index = await captureComponentIndex({repositoryRoot: root, inputs, stageRoot: join(root, "release/stage"),
    inputRoot: emulatorInput.outputRoot, roots});
  const checked = validateComponentIndex(JSON.parse(await readFile(path, "utf8")));
  if (canonicalJson(checked) !== canonicalJson(index)) {throw new Error("COMPONENT_INDEX_MATERIALIZATION_MISMATCH");}
  await buildDistribution();
  await checkDistribution({materializedRoots: roots});
  console.log("components-verify: full materialization equals index-derived files, client, fingerprints and bundle identities");
}
