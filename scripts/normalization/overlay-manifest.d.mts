export function overlayPlatformSpec(platformId: string): {
  kind: string;
  hasEncoding: boolean;
  alwaysIsolate: boolean;
  fontExtensions: readonly string[];
  supportsUifCodepage: boolean;
  resolveRoot: (files: readonly {logicalKey: string; sizeBytes: number}[], fallbackPrefix: string) => string;
} | null;
export function detectOverlayFontPath(files: readonly {logicalKey: string}[], projectRoot: string, fontExtensions: readonly string[]): string | undefined;
export function detectOverlayTextEncoding(
  spec: {kind: string; hasEncoding: boolean; cp932FontRemapScriptExts?: readonly string[]},
  writtenFiles: readonly {logicalKey: string; path?: string; sizeBytes: number}[],
  resolvedFontPath?: string,
  signal?: AbortSignal,
): Promise<string | undefined>;
export function buildOverlayManifestBytes(options: Record<string, unknown>): Buffer;
export function makeOverlayPaths(projectRoot: string, id: string): {overlayRoot: string; manifest: string};
