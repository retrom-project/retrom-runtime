export type PS2Region = "STANDARD" | "CN";

const ISO9660_SECTOR_BYTES = 2048;

/**
 * Identify PlayStation 2 regional BIOS requirements from SYSTEM.CNF's BOOT2 entry.
 * Official Mainland China (NTSC-C, SCPH-50009) releases use SCCS/SLCS serials and
 * require the Chinese BIOS (`rom0:ADDROM2` + `rom2` GB18030 font table).
 */
export function identifyPS2RegionFromSystemCnf(text: string): PS2Region | null {
  const match = /^\s*BOOT2\s*=\s*cdrom0:[\\/]*([^\s;]+)/imu.exec(text);
  if (!match) {return null;}
  const executable = match[1].trim().split(/[\\/]/u).at(-1) ?? "";
  if (!executable) {return null;}
  if (/^S[CL]CS[_-]\d{3}\.?\d{2}$/iu.test(executable)) {return "CN";}
  return "STANDARD";
}

/** Parse the root directory extent from a 2048-byte ISO-9660 Primary Volume Descriptor sector. */
export function parseIso9660Pvd(sector: Uint8Array): {rootLba: number; rootSize: number} | null {
  if (sector.byteLength < ISO9660_SECTOR_BYTES || sector[0] !== 0x01) {return null;}
  if (sector[1] !== 0x43 || sector[2] !== 0x44 || sector[3] !== 0x30 || sector[4] !== 0x30 || sector[5] !== 0x31) {
    return null;
  }
  const view = new DataView(sector.buffer, sector.byteOffset, sector.byteLength);
  const rootRecordLen = sector[156];
  if (rootRecordLen < 34) {return null;}
  const rootLba = view.getUint32(158, true);
  const rootSize = view.getUint32(166, true);
  if (rootLba === 0 || rootSize === 0) {return null;}
  return {rootLba, rootSize};
}

/** Locate a named file entry (case-insensitive, stripping ISO-9660 `;1` version suffix) in a root directory extent. */
export function findIso9660Entry(rootDir: Uint8Array, targetName: string): {lba: number; size: number} | null {
  const want = targetName.toUpperCase();
  const view = new DataView(rootDir.buffer, rootDir.byteOffset, rootDir.byteLength);
  let pos = 0;
  while (pos < rootDir.byteLength) {
    const recLen = rootDir[pos];
    if (recLen === 0) {
      const nextSector = (Math.floor(pos / ISO9660_SECTOR_BYTES) + 1) * ISO9660_SECTOR_BYTES;
      if (nextSector <= pos) {break;}
      pos = nextSector;
      continue;
    }
    if (recLen < 34 || pos + recLen > rootDir.byteLength) {break;}
    const nameLen = rootDir[pos + 32];
    if (33 + nameLen <= recLen) {
      const rawName = new TextDecoder("latin1").decode(rootDir.subarray(pos + 33, pos + 33 + nameLen));
      const baseName = rawName.split(";", 1)[0].toUpperCase();
      if (baseName === want) {
        const lba = view.getUint32(pos + 2, true);
        const size = view.getUint32(pos + 10, true);
        return {lba, size};
      }
    }
    pos += recLen;
  }
  return null;
}
