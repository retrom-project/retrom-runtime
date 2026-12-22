import type {ContentInputPolicyV1, ManagedInputPolicyV1} from "../../contracts/content-io/v1/content-io.js";
import {validateFetchPolicy, type FetchPolicy} from "../content-io/fetch-policy.js";
import {validateContentPolicies, validateManagedPolicy} from "../content-io/policy.js";
import {contentBoundaries} from "./content-policies.js";
export type ResourceKind =
  | "ROM_BLOB"
  | "FILE_TREE"
  | "SEEKABLE_BLOB"
  | "NATIVE_WEB"
  | "ISOLATED_WEB"
  | "BIOS_BUNDLE"
  | "EXTERNAL_FILE_SET"
  | "WASM4_CART";

export type TargetOptionsType = "array" | "boolean" | "integer" | "object" | "string";
export type TargetOptionsTypeDeclaration<Type extends TargetOptionsType> =
  | Type
  | readonly [Type, "null"];

export type TargetOptionsStringSchema = Readonly<{
  type: TargetOptionsTypeDeclaration<"string">;
  enum?: readonly string[];
  format?: "safe-path";
  minLength?: number;
  maxLength?: number;
}>;

export type TargetOptionsIntegerSchema = Readonly<{
  type: TargetOptionsTypeDeclaration<"integer">;
  minimum?: number;
  maximum?: number;
}>;

export type TargetOptionsBooleanSchema = Readonly<{
  type: TargetOptionsTypeDeclaration<"boolean">;
}>;

export type TargetOptionsArraySchema = Readonly<{
  type: TargetOptionsTypeDeclaration<"array">;
  items: TargetOptionsPropertySchema;
  minItems?: number;
  maxItems: number;
}>;

export type TargetOptionsObjectSchema = Readonly<{
  type: TargetOptionsTypeDeclaration<"object">;
  additionalProperties: false;
  properties: Readonly<Record<string, TargetOptionsPropertySchema>>;
  required: readonly string[];
}>;

export type TargetOptionsPropertySchema =
  | TargetOptionsStringSchema
  | TargetOptionsIntegerSchema
  | TargetOptionsBooleanSchema
  | TargetOptionsArraySchema
  | TargetOptionsObjectSchema;

export type TargetOptionsSchema = TargetOptionsObjectSchema & Readonly<{type: "object"}>;

export type FrameMode =
  | "NONE"
  | "SAME_ORIGIN_BLANK"
  | "SAME_ORIGIN_RESOURCE"
  | "ISOLATED_ORIGIN_RESOURCE";

export type VideoMode = "original" | "pixel" | "smooth" | "sharp-bilinear" | "adaptive-sharpen";
export type RenderResolution = "auto" | "720p" | "1080p" | "1440p" | "native";
export type MultiplayerCapabilities = Readonly<{
  maxPorts: 1 | 2 | 3 | 4;
  mediaStream: boolean;
  remoteInput: boolean;
  rollback: boolean;
}>;

export type ProviderCapabilities = {
  pause: boolean;
  screenshot: boolean;
  checkpoint: boolean;
  standardGamepad: boolean;
  frameCounter: boolean;
  volume: boolean;
};

export type AdapterDeclaration = {
  id: string;
  kind: string;
  abi: string;
  saveSemantics?: "NO_SAVE";
  checkpoint: {
    writeFormat: string;
    readFormats: readonly string[];
    semantics: "INSTANT" | "GAME_SAVE";
  } | null;
  capabilities: ProviderCapabilities;
};

export type TargetInputDeclaration = {
  role: string;
  kind: ResourceKind;
  cardinality: "ONE" | "MANY";
  optional: boolean;
};

export type TargetAssetReference = Readonly<{path: string; sha256: string}>;
export type TargetContentRequirements = Readonly<{kind: "DECRYPTED_NCSD_NCCH"}> |
 Readonly<{kind: "FLYCAST_CARTRIDGE"; platform: "naomi" | "naomi2" | "atomiswave"; catalog: TargetAssetReference; core: TargetAssetReference}>;
export type TargetArcadeDAT = Readonly<{format: "ARCADE_XML"; asset: TargetAssetReference; core: TargetAssetReference; provenance: TargetAssetReference}>;

export type TargetDeclaration = {
  contentRequirements?: TargetContentRequirements;
  arcadeDAT?: TargetArcadeDAT;
  /** Offline configuration capability; the DAT digest is tied to this built Target. */
  romSetSelection?: Readonly<{datSHA256: string; driver: "CONTENT_BASENAME" | "MACHINE_OPTION"}>;
  id: string;
  displayName: string;
  adapterId: string;
  targetOptionsSchema: TargetOptionsSchema;
  requiresThreads: boolean;
  frameMode: FrameMode;
  nativeSettings: boolean;
  inputFilter: boolean;
  /** Runtime-owned input policy, consumed through getInputCapabilities(). */
  hostKeyboardShortcuts: readonly ("PAUSE" | "MENU")[];
  videoModes: readonly VideoMode[];
  renderResolutions?: readonly RenderResolution[];
  multiplayer?: MultiplayerCapabilities;
  inputs: readonly TargetInputDeclaration[];
  contentIO: Readonly<Record<string, ContentInputPolicyV1>>;
  contentMembers?: Readonly<Record<string, Readonly<Record<string, ManagedInputPolicyV1>>>>;
  fetchPolicy?: Partial<FetchPolicy>;
  checkpointMaxBytes: number | null;
  assetPaths: readonly string[];
  /** Packaged core bytes used for save identity. Empty when the engine belongs to game content. */
  coreAssetPaths: readonly string[];
  /** Assets read lazily during gameplay, prepared with game content when requested by the Host. */
  preloadAssetPaths?: readonly string[];
  implementation: Readonly<Record<string, unknown>>;
};

export type ProviderDefinition = {
  providerId: string;
  providerVersion: string;
  providerApiVersion: 1;
  adapters: readonly AdapterDeclaration[];
  targets: readonly TargetDeclaration[];
};

export function defineAdapter<const Definition extends AdapterDeclaration>(definition: Definition): Definition {
  const hasCheckpoint = definition.checkpoint !== null;
  const noSave = definition.saveSemantics === "NO_SAVE";
  if (noSave === hasCheckpoint || definition.capabilities.checkpoint !== hasCheckpoint) {
    throw new Error("PROVIDER_NO_SAVE_INVALID");
  }
  if (definition.checkpoint && !["INSTANT", "GAME_SAVE"].includes(definition.checkpoint.semantics)) {
    throw new Error("PROVIDER_CHECKPOINT_SEMANTICS_INVALID");
  }
  return definition;
}

export function defineTarget<const Definition extends TargetDeclaration>(definition: Definition): Definition {
  if (!Array.isArray(definition.coreAssetPaths) ||
    new Set(definition.coreAssetPaths).size !== definition.coreAssetPaths.length ||
    definition.coreAssetPaths.some(path => !definition.assetPaths.includes(path))) {
    throw new Error("PROVIDER_CORE_ASSETS_INVALID");
  }
  const contentIO = validateContentPolicies(definition.inputs.map((input) => input.role), definition.contentIO, Object.keys(contentBoundaries));
  const contentMembers = Object.fromEntries(Object.entries(definition.contentMembers ?? {}).map(([role, members]) => {
    if (!(role in contentIO) || !("bridge" in contentIO[role])) {throw new Error("PROVIDER_CONTENT_POLICY_INVALID");}
    return [role, Object.freeze(Object.fromEntries(Object.entries(members).map(([name, policy]) => [name, validateManagedPolicy(policy)])))];
  }));
  const fetchPolicy = definition.fetchPolicy === undefined ? undefined : validateFetchPolicy(definition.fetchPolicy);
  const policies=Object.values(contentIO), assets=[...definition.assetPaths];
  if(policies.some(policy=>"bridge" in policy)){assets.push("assets/content-io/worker.mjs");}
  if(policies.some(policy=>"bridge" in policy && policy.bridge==="SYNC_WORKER")){assets.push("assets/content-io/sync-client.mjs");}
  return {...definition, contentIO, contentMembers: Object.freeze(contentMembers),
    ...(fetchPolicy ? {fetchPolicy} : {}), assetPaths:Object.freeze([...new Set(assets)])};
}

export function defineProvider<const Definition extends ProviderDefinition>(definition: Definition): Definition {
  for (const adapter of definition.adapters) {defineAdapter(adapter);}
  const adapterIds = new Set(definition.adapters.map((adapter) => adapter.id));
  if (adapterIds.size !== definition.adapters.length) {throw new Error("PROVIDER_ADAPTER_DUPLICATE");}
  const targetIds = new Set(definition.targets.map((target) => target.id));
  if (targetIds.size !== definition.targets.length) {throw new Error("PROVIDER_TARGET_DUPLICATE");}
  for (const target of definition.targets) {
    if (!adapterIds.has(target.adapterId)) {throw new Error("PROVIDER_TARGET_ADAPTER_UNKNOWN");}
  }
  return {...definition, targets: definition.targets.map(defineTarget)};
}
