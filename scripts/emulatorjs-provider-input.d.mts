import type {DevelopmentFork} from "./emulatorjs-development-forks.mjs";
import type {ForkRelease} from "./emulatorjs-fork-releases.mjs";

export type EmulatorJsArchiveSource = {
  archive: {name: string; sha256: string; sizeBytes: number; url: string};
  commit: string;
  id: string;
  licenseRoots: readonly string[];
  repository: string;
  tag: string;
  members?: ReadonlyArray<{path: string; sha256: string; sizeBytes: number}>;
};

export type EmulatorJsProviderInput = {
  allowDevelopmentForks?: boolean;
  developmentRoots?: ReadonlyMap<string, string>;
  candidate?: boolean;
  coreDirectories?: Record<string, string>;
  cacheRoot: string;
  catalog: {
    developmentCores?: readonly import("./emulatorjs-core-candidate.mjs").EmulatorJsCoreSource[];
    schemaVersion: number;
    forks?: readonly ForkRelease[];
    developmentForks?: readonly DevelopmentFork[];
    releases: readonly EmulatorJsArchiveSource[];
    components?: ReadonlyArray<EmulatorJsArchiveSource & {releaseId: string}>;
    overrides: ReadonlyArray<{
      destination: string;
      runtimeCore: string;
      sha256: string;
      sizeBytes: number;
      sourceRelease: string;
      url: string;
    }>;
  };
  definition: {
    targets: ReadonlyArray<{
      assetPaths: readonly string[];
      implementation: {
        coreAssetPath: string;
        coreSha256: string;
        coreSizeBytes: number;
        release: string;
        runtimeCore: string;
      };
    }>;
  };
  extractArchive: (archive: string, destination: string, selections: string[]) => Promise<void>;
  fetchBytes: (url: string, maximum: number) => Promise<Uint8Array>;
  outputRoot: string;
};

export function materializeEmulatorJsProviderInput(input: EmulatorJsProviderInput): Promise<string>;
export function checkEmulatorJsProviderInput(input: EmulatorJsProviderInput): Promise<string>;
export function selectedEmulatorJsArchives(catalog: EmulatorJsProviderInput["catalog"], definition: EmulatorJsProviderInput["definition"]):
  Array<{source: EmulatorJsArchiveSource; releaseId: string; component: boolean; selections: string[]}>;

export function currentInput(): Promise<EmulatorJsProviderInput>;
