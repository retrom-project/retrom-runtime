import type {Normalizer} from "./pipeline.mjs";
export const renpyCustomRpa: Normalizer;
export function decodeRpaPickle(bytes: Uint8Array): unknown;
export function encodeRpaPickle(entries: Array<[string, Array<[bigint, bigint, Buffer]>]>): Buffer;
