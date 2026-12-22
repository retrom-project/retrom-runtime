export const UIF_CODEPAGE_BYTES: number;
export function parseUifCharacterSubstitution(bytes: Uint8Array): {sources: string[]; targets: string[]} | null;
export function buildCp932CodepageTable(sources: readonly string[], targets: readonly string[]): Buffer;
