import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";
export const avg32SaveFormat = "avg32-save-files-v1";
export const avg32SaveMaximum = 128 * 1024 * 1024;
export type Avg32Snapshot = FileSaveSnapshot & {format: "avg32-save-files"};

const avg32Layouts: readonly (readonly [header: number, slotSize: number])[] = [
  [0x01454, 0x1f400],
  [0x01468, 0x20000],
  [0x01468, 0x21fa0],
  [0x048c0, 0x253f8],
];

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {bytes[i] = binary.charCodeAt(i);}
  return bytes;
}

export function hasValidAvg32Slot(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const [header, slotSize] of avg32Layouts) {
    if (bytes.byteLength < header + slotSize) {continue;}
    const maxSlots = Math.min(32, Math.floor((bytes.byteLength - header) / slotSize));
    for (let slot = 0; slot < maxSlots; slot++) {
      if (view.getInt32(header + slot * slotSize, true) === 1) {return true;}
    }
  }
  return false;
}

function assertAvg32SlotProgress(snapshot: FileSaveSnapshot): void {
  const hasSlot = snapshot.files.some(entry =>
    typeof entry.data === "string" && /^[^/]+\.(?:sav|ini)$/u.test(entry.path) && hasValidAvg32Slot(decodeBase64(entry.data)),
  );
  if (!hasSlot) {throw new Error("AVG32_NO_SAVE");}
}

const codec = fileSaveCodec({format: "avg32-save-files", maximum: avg32SaveMaximum, decodedMaximum: avg32SaveMaximum,
  invalid: "AVG32_CHECKPOINT_INVALID", noSave: "AVG32_NO_SAVE",
  progress: (path, size) => /^[^/]+\.(?:sav|ini)$/u.test(path) && size > 0x01454});

export function encodeAvg32Save(snapshot: Avg32Snapshot, identity: string): Uint8Array {
  const encoded = codec.encode(snapshot, identity);
  assertAvg32SlotProgress(snapshot);
  return encoded;
}

export function decodeAvg32Save(bytes: Uint8Array, identity: string): Avg32Snapshot {
  const snapshot = codec.decode(bytes, identity) as Avg32Snapshot;
  assertAvg32SlotProgress(snapshot);
  return snapshot;
}
