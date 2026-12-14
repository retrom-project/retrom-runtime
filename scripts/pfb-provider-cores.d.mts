export function additionalPFBProviderCoreAssets(
  targets: readonly {readonly assetPaths: readonly string[]}[],
  baseFiles: Record<string, {sha256: string; sizeBytes: number}>,
): Set<string>;
export function readPFBProviderCoreFiles(
  outputRoot: string, providerId: string, staging: string,
  assetIndex: Record<string, {sha256: string; sizeBytes: number}>,
  candidateAssets?: ReadonlySet<string>,
): Promise<Array<{path: string; contents: Buffer; switchesFromThreaded?: boolean}>>;
export function requireBaseContentPairs(
  targets: readonly Pick<import("../src/provider/declarations.js").TargetDeclaration, "contentRequirements" | "arcadeDAT">[],
  files: readonly {path: string; sha256: string}[],
): void;
export function pfbCoreInputOverrides(
  files: readonly {path: string; sha256: string; sizeBytes: number; switchesFromThreaded?: boolean}[],
): Record<string, {
  sha256: string;
  sizeBytes: number;
  artifactSetSha256: string;
  asset?: string;
  requiresThreads?: boolean;
  artifactFlavor?: "WASM" | "THREAD_WASM" | "OVERRIDE";
}>;
export function applyRebuiltArcadeDATPairs<
  Target extends {arcadeDAT?: import("../src/provider/declarations.js").TargetArcadeDAT},
>(
  targets: readonly Target[],
  files: readonly {path: string; sha256: string; contents: Uint8Array}[],
): Target[];
