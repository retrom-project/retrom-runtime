export type CatSceneClassification = {
  encoding: "utf8" | "gbk" | "cp932" | null;
  isFontRemappedCp932: boolean;
  nonAsciiSlices: number;
  cp932Punct: number;
  sjisInvalidSlices: number;
};

export function extractCatSceneDialogueSlices(raw: Uint8Array, maxBytes?: number): Buffer[];
export function classifyCatSceneDialogueBytes(slices: readonly Uint8Array[]): CatSceneClassification;
export function detectCatSystem2OverlayTextEncoding(
  writtenFiles: readonly {logicalKey: string; path?: string; sizeBytes: number}[],
  resolvedFontPath?: string,
  signal?: AbortSignal,
): Promise<"utf8" | "gbk" | "cp932" | undefined>;
export function detectCatSystem2ProjectTextEncoding(
  context: {files: readonly {logicalKey: string; sizeBytes: number}[]; locators?: Record<string, unknown>},
  projectRoot: string,
  signal?: AbortSignal,
): Promise<{textEncoding: "utf8" | "gbk" | "cp932" | undefined; isFontRemappedCp932: boolean}>;
