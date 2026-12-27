export type KifLocator = {path: string; offset: number; sizeBytes: number};
export type KifArchiveEntry = {name: string; offset: number; size: number};
export type KifArchiveResult = {
  encrypted: boolean;
  decryptBlock: ((bytes: Buffer) => Buffer) | null;
  entries: KifArchiveEntry[];
};
export type ScannedCatSystem2MediaClip = {
  kind: "loose" | "kif";
  claimKeys: string[];
  sources: string[];
  size: number;
  identitySeed: string;
};

export function makeCatSystem2Blowfish(keyBytes: Uint8Array): ((bytes: Buffer) => Buffer) | null;
export function kifHash(bytes: Uint8Array): number;
export function kifFirstUint32(seed: number): number;
export function decryptKifFilename(raw: Uint8Array, v2Hash: number, index: number): string;
export function readCatSystem2VCode2FromBytes(bytes: Uint8Array): Uint8Array | null;
export function openKifArchive(
  locator: KifLocator,
  size: number,
  getVCode2: () => Promise<Uint8Array | null>,
  signal?: AbortSignal,
): Promise<KifArchiveResult | null>;
export function scanCatSystem2Media(
  context: {
    files: Array<{logicalKey: string; name: string; sizeBytes: number; sha256: string}>;
    locators: Record<string, KifLocator>;
    signal?: AbortSignal;
  },
  projectRoot: string,
): Promise<ScannedCatSystem2MediaClip[]>;
