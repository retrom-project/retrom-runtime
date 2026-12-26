/** Existing adapter limits, extracted without changing accepted input sizes. */
export const contentLimits = Object.freeze({
  signedDisc: 2 ** 31 - 1,
  /** Standard 3DS cartridge / NCSD / NCCH size ceiling (4 GiB, safe under 64-bit VFS/Content I/O offsets). */
  largeRom: 4 * 1024 * 1024 * 1024,
  np2kaiDisk: 512 * 1024 * 1024,
  firmwareFile: 64 * 1024 * 1024,
  gbeRom: 0x200000,
  /** Largest PAK32 size safe for OpenBOR's 32-bit int filecache_init sector math (2 GiB - 32 KiB). */
  openborPak: 2 ** 31 - 32 * 1024,
  webmsxMedia: 16 * 1024 * 1024,
  ruffleSwf: 64 * 1024 * 1024,
  j2meJar: 64 * 1024 * 1024,
  fantasyFile: 8 * 1024 * 1024,
  wasm4Cart: 65536,
  nxengineFile: 32 * 1024 * 1024,
  vmrpFile: 32 * 1024 * 1024,
  symbianPackage: 128 * 1024 * 1024,
  symbianFirmware: 256 * 1024 * 1024,
  pspAsset: 128 * 1024 * 1024,
  translationFile: 64 * 1024 * 1024,
  indexedFile: Number.MAX_SAFE_INTEGER,
});
