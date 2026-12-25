export function makeCatSystem2Blowfish(keyBytes: Uint8Array): ((bytes: Buffer) => Buffer) | null;
export function kifHash(bytes: Uint8Array): number;
export function kifFirstUint32(seed: number): number;
export function decryptKifFilename(raw: Uint8Array, v2Hash: number, index: number): string;
export function readCatSystem2VCode2FromBytes(bytes: Uint8Array): Uint8Array | null;
