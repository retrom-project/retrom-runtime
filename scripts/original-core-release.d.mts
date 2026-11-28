export function validOriginalCoreRelease(source: unknown): boolean;
export function originalCoreDevelopmentSource(source: unknown): unknown;
export function validateOriginalCoreMetadata(source: unknown, metadata: unknown): void;
export function stageOriginalCoreRelease(
  source: unknown,
  metadata: unknown,
  download: (url: string, maximum: number) => Promise<Uint8Array>,
  stage: URL,
  repositoryRoot?: URL,
): Promise<string[]>;
