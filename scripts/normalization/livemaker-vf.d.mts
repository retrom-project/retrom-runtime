export const VF_COMPRESS: Readonly<{
  ZLIB: 0;
  NONE: 1;
  ENCRYPTED: 2;
  ENCRYPTED_ZLIB: 3;
}>;
export function normalizeLivemakerKey(raw: string): string;
export function unscrambleVf(data: Buffer): Buffer;
