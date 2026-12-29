import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const qlieSaveFormat = "qlie-save-files-v1";
export const qlieSaveMaximum = 128 * 1024 * 1024;
export type QlieSaveSnapshot = FileSaveSnapshot & {format: "qlie-save-files"};

const imosaveMagic = [0x4e, 0x4d, 0x32, 0xfd] as const;
const imosaveSignature = "IMOSAVE110";
const imosaveHeaderBytes = 22;

export function isQlieSlotPayload(bytes: Uint8Array): boolean {
  if (bytes.byteLength < imosaveHeaderBytes) {return false;}
  for (let i = 0; i < imosaveMagic.length; i++) {
    if (bytes[i] !== imosaveMagic[i]) {return false;}
  }
  for (let i = 0; i < imosaveSignature.length; i++) {
    if (bytes[12 + i] !== imosaveSignature.charCodeAt(i)) {return false;}
  }
  return true;
}

export function isQlieSlotPayloadBase64(data: string | undefined): boolean {
  if (!data || data.length < 32) {return false;}
  let decoded: string;
  try {decoded = atob(data.slice(0, 32));}
  catch {return false;}
  if (decoded.length < imosaveHeaderBytes) {return false;}
  const header = new Uint8Array(imosaveHeaderBytes);
  for (let i = 0; i < imosaveHeaderBytes; i++) {header[i] = decoded.charCodeAt(i);}
  return isQlieSlotPayload(header);
}

const codec = fileSaveCodec({
  format: "qlie-save-files",
  maximum: qlieSaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  deletions: false,
  invalid: "QLIE_CHECKPOINT_INVALID",
  noSave: "QLIE_NO_SAVE",
  progress: (_path, sizeBytes, data) => sizeBytes >= imosaveHeaderBytes && isQlieSlotPayloadBase64(data),
});

export const encodeQlieSave = codec.encode;
export const decodeQlieSave = (bytes: Uint8Array, identity: string) =>
  codec.decode(bytes, identity) as QlieSaveSnapshot;
