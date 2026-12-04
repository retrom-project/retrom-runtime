import {loadComponentReferenceBuild} from "./component-references.mjs";
import {jsonBytes} from "./component-index.mjs";

/** Stable installation layout shared by the indexed release and full Provider candidates. */
export async function loadComponentProfiles({repositoryRoot, providerId}) {
  if (!["emulatorjs", "retrom-runtime"].includes(providerId)) {
    throw new Error("COMPONENT_PROFILES_PROVIDER_INVALID");
  }
  const {profilesByProvider} = await loadComponentReferenceBuild({repositoryRoot});
  return jsonBytes(profilesByProvider[providerId]);
}
