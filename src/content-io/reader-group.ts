import {fail} from "./errors.js";
import {integer, isDigest} from "./source.js";

export type GroupFileEntry = {fileId: string; objectKey: string; sizeBytes: number};
export type GroupAddressOptions = {
  files: readonly GroupFileEntry[];
  sessionId: string;
  channelId: string;
  epoch: number;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function parseGroupFiles(options: GroupAddressOptions): Map<string, GroupFileEntry> {
  if (typeof document !== "undefined" || !Array.isArray(options.files) || options.files.length < 1 || options.files.length > 128 ||
    ![options.sessionId, options.channelId].every(value => uuid.test(value)) || !integer(options.epoch, 1, 2147483647)) {
    fail("SOURCE_INVALID");
  }
  const files = new Map<string, GroupFileEntry>();
  for (const entry of options.files) {
    if (!uuid.test(entry.fileId) || !isDigest(entry.objectKey) || !integer(entry.sizeBytes) || files.has(entry.fileId)) {
      fail("SOURCE_INVALID");
    }
    files.set(entry.fileId, entry);
  }
  return files;
}
