import type {ProviderDefinition} from "../src/provider/declarations.js";
import type {ProviderManifest} from "../src/provider/manifest.js";
import type {ProviderBundleResult} from "./provider-bundle.mjs";

export type RetromRuntimeProviderBuildInput = {
  definition: ProviderDefinition;
  entryPoint: string;
  manifest: ProviderManifest;
  outputRoot: string;
  stageRoot: string;
  sourceTreeSha256?: string;
  /** null is reserved for the transaction's temporary components-update bootstrap. */
  componentProfileBytes?: Uint8Array | null;
};

export function buildRetromRuntimeProviderBundle(
  input: RetromRuntimeProviderBuildInput,
): Promise<ProviderBundleResult>;

export type EmulatorJsProviderBuildInput = Omit<RetromRuntimeProviderBuildInput, "stageRoot"> & {
  allowDevelopmentForks?: boolean;
  sourceCatalog: unknown;
  sourceRoot: string;
};

export function buildEmulatorJsProviderBundle(
  input: EmulatorJsProviderBuildInput,
): Promise<ProviderBundleResult>;

export function canonicalJsonBytes(value: unknown): Buffer;
