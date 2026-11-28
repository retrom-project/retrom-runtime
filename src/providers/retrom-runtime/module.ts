import {
  validateProviderLaunchRequest,
  validateRuntimeHost,
  type AssetIndexV1,
  type RuntimeHostV1,
} from "../../provider/module-api.js";
import {retromRuntimeProviderDefinition} from "./catalog.js";
import {createRetromRuntimePlayer} from "./provider-runtime.js";
export {reclaimContentCache} from "../../content-io/store/reclaim.js";
export {clearContentCache, inspectContentCache} from "../../content-io/store/management.js";

declare const __RETROM_PROVIDER_ASSET_INDEX__: AssetIndexV1;

export const providerId = retromRuntimeProviderDefinition.providerId;
export const providerVersion = retromRuntimeProviderDefinition.providerVersion;
export const providerApiVersion = 1 as const;

export async function createRuntime(value: unknown, host: RuntimeHostV1) {
  const request = validateProviderLaunchRequest(value, retromRuntimeProviderDefinition);
  const validatedHost = validateRuntimeHost(host);
  if (request.runtime.targetId === "catsystem2" && !validatedHost.storageOwner) {throw new Error("PROVIDER_HOST_INVALID");}
  return createRetromRuntimePlayer(request, validatedHost, embeddedAssetIndex());
}

function embeddedAssetIndex(): AssetIndexV1 {
  return typeof __RETROM_PROVIDER_ASSET_INDEX__ === "undefined" ? {} : __RETROM_PROVIDER_ASSET_INDEX__;
}
