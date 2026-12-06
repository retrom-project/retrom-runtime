import assert from "node:assert/strict";
import {cp, mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {loadComponentProfiles} from "./component-profiles.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

test("PFB additions retain authenticated published profiles; formal builds still reject them", async () => {
  const bytes = await loadComponentProfiles({repositoryRoot: root, providerId: "retrom-runtime", pfbCandidate: true});
  const profile = JSON.parse(Buffer.from(bytes).toString());
  assert.ok(profile.components.length > 30);
  assert.ok(!profile.components.some(component => component.id === "native-softpal"));
  await assert.rejects(loadComponentProfiles({repositoryRoot: root, providerId: "retrom-runtime"}), /COMPONENT_/u);
});

test("PFB mode cannot hide drift in published or local source facts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "retrom-pfb-profiles-"));
  try {
    await cp(join(root, "components"), join(directory, "components"), {recursive: true});
    await mkdir(join(directory, "dist/providers/emulatorjs"), {recursive: true});
    const {emulatorJsSourceCatalog} = await import("../dist/providers/emulatorjs/source-catalog.js");
    await writeFile(join(directory, "dist/providers/emulatorjs/source-catalog.js"),
      `export const emulatorJsSourceCatalog = ${JSON.stringify(emulatorJsSourceCatalog)};`);
    const original = JSON.parse(await readFile(join(root, "provider-sources.json"), "utf8"));
    const options = {repositoryRoot: directory, providerId: "retrom-runtime", pfbCandidate: true};
    for (const change of [
      sources => {sources.localAssets.push({source: "another.js", output: "runtime/another.js"});},
      sources => {sources.upstreamReleases[0].commit = "f".repeat(40);},
    ]) {
      const sources = JSON.parse(JSON.stringify(original)); change(sources);
      await writeFile(join(directory, "provider-sources.json"), JSON.stringify(sources));
      await assert.rejects(loadComponentProfiles(options), /COMPONENT_INDEX_STALE/u);
    }
  } finally {await rm(directory, {recursive: true, force: true});}
});
