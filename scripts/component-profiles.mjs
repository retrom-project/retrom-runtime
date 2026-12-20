import {loadComponentReferenceBuild} from "./component-references.mjs";
import {jsonBytes} from "./component-index.mjs";
import {loadProviderSources} from "./provider-sources.mjs";
import {emulatorJsSourceCatalog} from "../src/providers/emulatorjs/source-catalog.ts";
import {pathToFileURL} from "node:url";
import {join} from "node:path";

/** Stable installation layout shared by the indexed release and full Provider candidates. */
export async function loadComponentProfiles({repositoryRoot, providerId, pfbCandidate = false}) {
  if (!["emulatorjs", "retrom-runtime"].includes(providerId)) {
    throw new Error("COMPONENT_PROFILES_PROVIDER_INVALID");
  }
  // A complete PFB bundle authenticates unpublished additions through its own
  // integrity/provenance. The installation profiles still describe the pinned,
  // published base. Checking that base against the committed index prevents a
  // candidate from concealing any changes to published sources or local assets.
  const sources = pfbCandidate
    ? {...await loadProviderSources(pathToFileURL(join(repositoryRoot, "/"))), developmentInputs: []}
    : undefined;
  const catalog = pfbCandidate
    ? {...emulatorJsSourceCatalog, developmentForks: [], developmentCores: []}
    : undefined;
  const {profilesByProvider} = await loadComponentReferenceBuild({repositoryRoot, sources, catalog});
  return jsonBytes(profilesByProvider[providerId]);
}
