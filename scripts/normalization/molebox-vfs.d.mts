import type {FileHandle} from "node:fs/promises";
interface MoleboxResourceRow {
  name: string | null; hash: string; directory: string; sizeBytes: number; flags: number; physicalFallback: number;
  key: Uint8Array; table: Uint8Array; packageIndex: number;
  blocks: {offset: number; packed: number; sizeBytes: number; flags: number; crc16: number}[];
}
interface MoleboxInventory {rows: MoleboxResourceRow[]; evidence: Record<string, unknown>}
export function inspectMolebox(handle: FileHandle, sourceSize: number, signal?: AbortSignal): Promise<MoleboxInventory | null>;
export function inspectMoleboxResources(handle: FileHandle, sourceSize: number, signal?: AbortSignal): Promise<(MoleboxInventory & {
  nativeHooks: {supported: false; loader: {flags: number; field20: number; field60: number; injectionFlag: boolean};
    packageMetadata: {packageIndex: number; offset: number; sizeBytes: number}[]; nodeFlags: unknown};
}) | null>;
export function moleboxResource(handle: FileHandle, sourceSize: number, row: MoleboxResourceRow, signal?: AbortSignal): AsyncGenerator<Uint8Array>;
