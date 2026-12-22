import {contentLoadingCapability} from "./content-loading.js";
import type { MultiplayerCapabilities, ProviderDefinition, TargetDeclaration } from "./declarations.js";

export type ProviderManifest = ReturnType<typeof projectProviderManifest>;

const multiPortNativeTargets = new Set([
  "butterscotch-gamemaker",
  "wasm4",
  "openbor",
  "mame-arcade",
]);

function multiplayerCapability(
  providerId: string,
  target: TargetDeclaration,
): { multiplayer: MultiplayerCapabilities } | Record<never, never> {
  if (target.multiplayer) {
    return {multiplayer: {...target.multiplayer}};
  }
  if (target.frameMode === "ISOLATED_ORIGIN_RESOURCE") {
    return {};
  }
  const maxPorts: 1 | 2 | 3 | 4 = providerId === "emulatorjs" || multiPortNativeTargets.has(target.id) ? 4 : 1;
  return {
    multiplayer: {
      maxPorts,
      mediaStream: true,
      remoteInput: true,
      rollback: false,
    },
  };
}

export function projectProviderManifest(definition: ProviderDefinition) {
  const adapters = new Map(definition.adapters.map((adapter) => [adapter.id, adapter]));
  const targets = definition.targets.map((target) => {
    const adapter = adapters.get(target.adapterId);
    if (!adapter) {throw new Error("PROVIDER_TARGET_ADAPTER_UNKNOWN");}
    const checkpoint = adapter.checkpoint === null || target.checkpointMaxBytes === null
      ? null
      : {
          maxBytes: target.checkpointMaxBytes,
          readFormats: sorted(adapter.checkpoint.readFormats),
          writeFormat: adapter.checkpoint.writeFormat,
          semantics: adapter.checkpoint.semantics,
        };
    if (adapter.capabilities.checkpoint !== (checkpoint !== null)) {
      throw new Error("PROVIDER_TARGET_CHECKPOINT_INVALID");
    }
    return {
      assetPaths: sorted(target.assetPaths),
      ...(target.arcadeDAT ? {arcadeDAT: target.arcadeDAT} : {}),
      ...(target.contentRequirements ? {contentRequirements: target.contentRequirements} : {}),
      capabilities: {
        ...contentLoadingCapability(target),
        ...multiplayerCapability(definition.providerId, target),
        checkpoint: adapter.capabilities.checkpoint,
        frameCounter: adapter.capabilities.frameCounter,
        frameMode: target.frameMode,
        inputFilter: target.inputFilter,
        nativeSettings: target.nativeSettings,
        pause: adapter.capabilities.pause,
        ...(target.renderResolutions?.length ? {renderResolutions: sorted(target.renderResolutions)} : {}),
        requiresThreads: target.requiresThreads,
        screenshot: adapter.capabilities.screenshot,
        standardGamepad: adapter.capabilities.standardGamepad,
        videoModes: sorted(target.videoModes),
        volume: adapter.capabilities.volume,
      },
      checkpoint,
      displayName: target.displayName,
      id: target.id,
      inputs: target.inputs.map((input) => {
        const policy = target.contentIO[input.role];
        return {...input, maxFileBytes: "maxFileBytes" in policy ? policy.maxFileBytes : null};
      }),
      targetOptionsSchema: target.targetOptionsSchema,
    };
  }).sort((left, right) => compareUtf8(left.id, right.id));
  return {
    clientModulePath: "client.mjs" as const,
    providerApiVersion: definition.providerApiVersion,
    providerId: definition.providerId,
    providerVersion: definition.providerVersion,
    schemaVersion: 1 as const,
    targets,
  };
}

function sorted<Value extends string>(values: readonly Value[]): Value[] {
  return [...new Set(values)].sort(compareUtf8);
}

function compareUtf8(left: string, right: string) {
  const encoder = new TextEncoder();
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  const sharedLength = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const difference = leftBytes[index] - rightBytes[index];
    if (difference !== 0) return difference;
  }
  return leftBytes.length - rightBytes.length;
}
