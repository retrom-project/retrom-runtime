// Synthetic PE fixtures for Kirikiri Z TEXT/#139 resources and Kirikiri 2 XOPT overlays.
const encoder = new TextEncoder();

function encodeUtf16Le(text: string): Uint8Array {
  return Uint8Array.from(Array.from(text).flatMap(c => [c.charCodeAt(0) & 255, c.charCodeAt(0) >>> 8]));
}

export function kirikiriOptionResourcePe(
  optionBytes: Uint8Array | string,
  options: {pe64?: boolean; resourceType?: string; resourceId?: number; langId?: number; extraText141?: string} = {},
): Uint8Array {
  const {pe64 = false, resourceType = "TEXT", resourceId = 139, langId = 1041, extraText141} = options;
  const payload = typeof optionBytes === "string" ? encoder.encode(optionBytes) : optionBytes;
  const extraPayload = extraText141 !== undefined ? encoder.encode(extraText141) : null;
  const typeUtf16 = encodeUtf16Le(resourceType);

  // Build resource section at file offset 0x200, RVA 0x1000.
  const rsrcRva = 0x1000;
  const rootDirOff = 0x00; // 16 + 8 = 24 bytes
  const typeDirOff = 0x20; // 16 + (1 or 2)*8
  const langDir1Off = 0x50; // 16 + 8 = 24 bytes
  const dataEntry1Off = 0x70; // 16 bytes
  const langDir2Off = 0x90;
  const dataEntry2Off = 0xb0;
  const typeNameOff = 0xd0; // 2 + typeUtf16.length
  const payload1Off = 0x100;
  const payload2Off = Math.ceil((payload1Off + payload.length) / 4) * 4;
  const rsrcSize = extraPayload ? payload2Off + extraPayload.length : payload1Off + payload.length;

  const bytes = new Uint8Array(0x200 + rsrcSize);
  const view = new DataView(bytes.buffer);
  bytes.set([0x4d, 0x5a]); // MZ
  view.setUint32(60, 0x80, true);
  view.setUint32(0x80, 0x4550, true); // PE\0\0
  view.setUint16(0x86, 1, true); // 1 section
  const optional = pe64 ? 240 : 224;
  view.setUint16(0x94, optional, true);
  view.setUint16(0x98, pe64 ? 0x20b : 0x10b, true);
  const directories = 0x98 + (pe64 ? 112 : 96);
  view.setUint32(directories - 4, 16, true);
  view.setUint32(directories + 16, rsrcRva, true);
  view.setUint32(directories + 20, rsrcSize, true);
  const section = 0x98 + optional;
  view.setUint32(section + 12, rsrcRva, true);
  view.setUint32(section + 16, rsrcSize, true);
  view.setUint32(section + 20, 0x200, true);

  const rsrc = new DataView(bytes.buffer, 0x200, rsrcSize);
  // Root directory: 1 named entry -> typeDirOff
  rsrc.setUint16(rootDirOff + 12, 1, true);
  rsrc.setUint32(rootDirOff + 16, 0x80000000 | typeNameOff, true);
  rsrc.setUint32(rootDirOff + 20, 0x80000000 | typeDirOff, true);
  // Resource type UTF-16LE name (length-prefixed)
  rsrc.setUint16(typeNameOff, resourceType.length, true);
  bytes.set(typeUtf16, 0x200 + typeNameOff + 2);

  // Type directory: numeric IDs
  rsrc.setUint16(typeDirOff + 14, extraPayload ? 2 : 1, true);
  rsrc.setUint32(typeDirOff + 16, resourceId, true);
  rsrc.setUint32(typeDirOff + 20, 0x80000000 | langDir1Off, true);
  if (extraPayload) {
    rsrc.setUint32(typeDirOff + 24, 141, true);
    rsrc.setUint32(typeDirOff + 28, 0x80000000 | langDir2Off, true);
  }

  // Language directory 1 -> dataEntry1Off
  rsrc.setUint16(langDir1Off + 14, 1, true);
  rsrc.setUint32(langDir1Off + 16, langId, true);
  rsrc.setUint32(langDir1Off + 20, dataEntry1Off, true);
  rsrc.setUint32(dataEntry1Off, rsrcRva + payload1Off, true);
  rsrc.setUint32(dataEntry1Off + 4, payload.length, true);
  bytes.set(payload, 0x200 + payload1Off);

  if (extraPayload) {
    rsrc.setUint16(langDir2Off + 14, 1, true);
    rsrc.setUint32(langDir2Off + 16, langId, true);
    rsrc.setUint32(langDir2Off + 20, dataEntry2Off, true);
    rsrc.setUint32(dataEntry2Off, rsrcRva + payload2Off, true);
    rsrc.setUint32(dataEntry2Off + 4, extraPayload.length, true);
    bytes.set(extraPayload, 0x200 + payload2Off);
  }
  return bytes;
}

export function kirikiriXoptPe(optionText: string, areaSize = 4076): Uint8Array {
  const payload = encoder.encode(optionText);
  const overlaySize = 20 + Math.max(areaSize, payload.length + 1);
  const peEnd = 0x240;
  const bytes = new Uint8Array(peEnd + overlaySize);
  const view = new DataView(bytes.buffer);
  bytes.set([0x4d, 0x5a]); // MZ
  view.setUint32(60, 0x80, true);
  view.setUint32(0x80, 0x4550, true);
  view.setUint16(0x86, 1, true);
  view.setUint16(0x94, 224, true);
  view.setUint16(0x98, 0x10b, true);
  view.setUint32(0x98 + 92, 16, true);
  const section = 0x98 + 224;
  view.setUint32(section + 12, 0x1000, true);
  view.setUint32(section + 16, 0x40, true);
  view.setUint32(section + 20, 0x200, true);

  bytes.set(encoder.encode("XOPT_EMBED_AREA_"), peEnd);
  view.setUint32(peEnd + 16, areaSize, true);
  bytes.set(payload, peEnd + 20);
  bytes[peEnd + 20 + payload.length] = 0;
  return bytes;
}
