import bindings from "./bindings.json" with {type: "json"};
import platforms from "./platforms.json" with {type: "json"};
import coreNames from "./core-names.json" with {type: "json"};
import contentFormats from "./content-formats.json" with {type: "json"};
import {emulatorJsProviderDefinition} from "../providers/emulatorjs/catalog.js";
import {retromRuntimeProviderDefinition} from "../providers/retrom-runtime/catalog.js";
import {projectProviderManifest} from "../provider/manifest.js";
import type {ProviderDefinition, TargetDeclaration} from "../provider/declarations.js";
import type {RuntimeContent} from "./types.js";
import {bindingControlGuide, type ControlGuide} from "./control-guides.js";
import {bindingInputSchema, type InputSchema} from "./input-schema.js";
import {bindingRemoteKeyMap} from "./remote-key-map.js";
import {configurationFailure} from "./validation.js";

export const runtimeProviders: readonly ProviderDefinition[] = [emulatorJsProviderDefinition, retromRuntimeProviderDefinition];
export type RuntimeBinding = {coreId: string; providerId: string; targetId: string; platformIds: string[];
  contentKinds: string[]; engine?: string; archiveExtensions?: string[]; romSetSelection?: {datSHA256: string};
  dependencyFiles?: {extensions: string[]}; controlGuide?: ControlGuide; inputSchema?: InputSchema; remoteKeyMap?: Record<string, number>};
export const runtimeBindings: readonly RuntimeBinding[] = bindings;
export const runtimePlatforms: readonly {id: string; displayName: string}[] = platforms;

export function runtimeCatalog(providerVersion?: string) {
  const cores = coreNames.map(core => ({...core, platformIds: [...new Set(runtimeBindings.filter(binding => binding.coreId === core.id)
    .flatMap(binding => binding.platformIds))].sort()}));
  return {providers: runtimeProviders.map(provider => projectProviderManifest(providerVersion ? {...provider, providerVersion} : provider)),
    bindings: runtimeBindings.map(binding => {
      const target = runtimeProviders.find(provider => provider.providerId === binding.providerId)?.targets
        .find(item => item.id === binding.targetId);
      const selection = target?.romSetSelection;
      return {
        ...binding,
        storageLayout: bindingStorageLayout(binding),
        controlGuide: bindingControlGuide(binding, target),
        inputSchema: bindingInputSchema(binding),
        remoteKeyMap: bindingRemoteKeyMap(binding),
        ...nativeArchives(binding),
        ...(binding.contentKinds.includes("ARCADE") ? {dependencyFiles: {extensions: binding.coreId === "mame_arcade" ? ["zip", "chd"] : ["zip"]}} : {}),
        ...(selection ? {romSetSelection: {datSHA256: selection.datSHA256}} : {}),
        ...(target?.contentRequirements?.kind === "FLYCAST_CARTRIDGE"
          ? {archiveExtensions: ["zip"], dependencyFiles: {extensions: ["zip", "chd"]}} : {}),
      };
    }), platforms: runtimePlatforms, cores};
}

export function bindingStorageLayout(binding: RuntimeBinding): "ZIP_STORE" | "FILES" {
  const projects = ["RPG_MAKER_PROJECT", "BGI_PROJECT", "SIGLUS_PROJECT", "REALLIVE_PROJECT", "AVG32_PROJECT", "TYRANOSCRIPT_PROJECT", "NXENGINE_PROJECT",
    "BUTTERSCOTCH_PROJECT", "KIRIKIRI_PROJECT", "ONS_PROJECT", "SCUMMVM_PROJECT", "CATSYSTEM2_PROJECT", "ARTEMIS_PROJECT", "YURIS_PROJECT", "RENPY_PROJECT",
    "SOFTPAL_PROJECT", "CMVS_PROJECT", "LIVEMAKER_PROJECT", "QLIE_PROJECT", "N2SYSTEM_PROJECT", "MAJIRO_PROJECT", "NEXAS_PROJECT", "SYSTEMNNN_PROJECT", "XSYSTEM4_PROJECT", "XSYSTEM35_PROJECT", "SYSTEM3_PROJECT", "FVP_PROJECT", "AI5WIN_PROJECT", "LOVE_PROJECT", "SHIINA_PROJECT", "WOLF_PROJECT"];
  return binding.contentKinds.some(kind => projects.includes(kind)) ? "ZIP_STORE" : "FILES";
}

/** Only a selected single-file target can interpret these files as disc or archive entries. */
export function contentEntryExtensions(platformId: string, coreId: string): readonly string[] {
  if (!runtimeBindings.some(binding => binding.coreId === coreId && binding.platformIds.includes(platformId) &&
    binding.contentKinds.includes("SINGLE_FILE"))) {return [];}
  const formats = contentFormats.cores as Readonly<Record<string, {extensions: readonly string[]}>>;
  const extensions = formats[coreId]?.extensions ?? [];
  const {target} = resolveRuntimeTarget(platformId, coreId, {kind: "SINGLE_FILE", entryFile: "content"});
  return target.inputs.some(item => item.role === "game-files")
    ? extensions
    : extensions.filter(ext => ext !== "cue" && ext !== "gdi");
}

/** A declared archive entry is input to the core, not an upload container to unpack. */
function nativeArchives(binding: RuntimeBinding): {archiveExtensions?: string[]} {
  if (!binding.contentKinds.includes("SINGLE_FILE")) {return {};}
  const formats = contentFormats.cores as Readonly<Record<string, {extensions: readonly string[]}>>;
  const extensions = formats[binding.coreId]?.extensions.filter(extension => ["zip", "7z"].includes(extension)) ?? [];
  return extensions.length ? {archiveExtensions: extensions} : {};
}

export function resolveRuntimeTarget(platformId: string, coreId: string, content: RuntimeContent):
  {binding: RuntimeBinding; provider: ProviderDefinition; target: TargetDeclaration} {
  const matches = runtimeBindings.filter(binding => binding.coreId === coreId && binding.platformIds.includes(platformId) &&
    binding.contentKinds.includes(content.kind) && (!binding.engine || content.kind === "RPG_MAKER_PROJECT" && binding.engine === content.engine));
  if (matches.length !== 1) {configurationFailure("RUNTIME_CORE_UNAVAILABLE", {coreId, platformId});}
  const binding = matches[0], provider = runtimeProviders.find(item => item.providerId === binding.providerId);
  const target = provider?.targets.find(item => item.id === binding.targetId);
  if (!provider || !target) {configurationFailure("RUNTIME_DECLARATION_INVALID");}
  return {binding, provider, target};
}

export function validateRuntimeCatalog(): void {
  for (const binding of runtimeBindings) {
    const provider = runtimeProviders.find(item => item.providerId === binding.providerId);
    if (!provider?.targets.some(target => target.id === binding.targetId)) {configurationFailure("RUNTIME_DECLARATION_INVALID");}
  }
}
