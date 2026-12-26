import {unzlibSync} from "fflate";
import type {RuntimeContentFile} from "./types.js";

/** Maximum leading bytes inspected from a Symbian SIS/SISX package to read its controller header. */
export const symbianSisSampleBytes = 128 * 1024;

export type SymbianDeviceProfile = "s60v3" | "s60v5";

export type SymbianDefaultOptions = {
  deviceProfile: SymbianDeviceProfile;
  opencRuntime?: boolean;
  qtRuntime?: boolean;
  rotation: "0";
};

// Official Symbian platform & runtime dependency UIDs embedded in SISX controller TLV records.
const S60V3_UIDS = [
  0x101f7961, // S60 3rd Edition
  0x102032be, // S60 3rd Edition FP1
  0x102752ae, // S60 3rd Edition FP2
] as const;

const S60V5_TOUCH_UIDS = [
  0x1028315f, // S60 5th Edition (Symbian OS 9.4, 360x640 touch)
  0x20022e6d, // Symbian^3
  0x20032de7, // Symbian Anna
  0x2003a678, // Symbian Belle
] as const;

const QT_UIDS = [
  0x2001e61c, // Qt core library package
] as const;

const OPENC_UIDS = [
  0x20009a80, // PIPS
  0x2000f866, // Open C++ (stdcpp)
] as const;

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(Buffer.from(value, "base64"));
}

function containsUint32LE(haystack: Uint8Array, uid: number): boolean {
  const b0 = uid & 0xff;
  const b1 = (uid >>> 8) & 0xff;
  const b2 = (uid >>> 16) & 0xff;
  const b3 = (uid >>> 24) & 0xff;
  for (let i = 0; i <= haystack.length - 4; i++) {
    if (haystack[i] === b0 && haystack[i + 1] === b1 && haystack[i + 2] === b2 && haystack[i + 3] === b3) {
      return true;
    }
  }
  return false;
}

function containsAsciiCI(haystack: Uint8Array, needle: string): boolean {
  const lower = needle.toLowerCase();
  const limit = haystack.length - lower.length;
  for (let i = 0; i <= limit; i++) {
    let match = true;
    for (let j = 0; j < lower.length; j++) {
      let c = haystack[i + j];
      if (c >= 0x41 && c <= 0x5a) {c += 0x20;}
      if (c !== lower.charCodeAt(j)) {match = false; break;}
    }
    if (match) {return true;}
  }
  return false;
}

function extractSisControllerChunks(prefix: Uint8Array): Uint8Array[] {
  const chunks: Uint8Array[] = [prefix];
  const scanLimit = Math.min(prefix.length - 2, 16384);
  for (let i = 0; i < scanLimit; i++) {
    if (prefix[i] !== 0x78) {continue;}
    const cmf = prefix[i + 1];
    if (cmf !== 0x01 && cmf !== 0x5e && cmf !== 0x9c && cmf !== 0xda) {continue;}
    try {
      const inflated = unzlibSync(prefix.subarray(i, Math.min(prefix.length, i + 65536)));
      if (inflated.byteLength >= 16) {
        chunks.push(inflated);
        break;
      }
    } catch {
      // Not a complete zlib stream at this offset; continue scanning.
    }
  }
  return chunks;
}

export function detectSymbianSisMetadata(prefix: Uint8Array): {
  deviceProfile: SymbianDeviceProfile;
  opencRuntime: boolean;
  qtRuntime: boolean;
} {
  const chunks = extractSisControllerChunks(prefix);
  const hasAnyUid = (uids: readonly number[]) =>
    chunks.some(chunk => uids.some(uid => containsUint32LE(chunk, uid)));
  const hasV3 = hasAnyUid(S60V3_UIDS);
  const hasV5 = hasAnyUid(S60V5_TOUCH_UIDS);
  const qtRuntime = hasAnyUid(QT_UIDS) || chunks.some(c => containsAsciiCI(c, "qtcore.dll"));
  const opencRuntime = qtRuntime || hasAnyUid(OPENC_UIDS) || chunks.some(c => containsAsciiCI(c, "libstdcpp.dll"));
  const deviceProfile: SymbianDeviceProfile = hasV5 && !hasV3 ? "s60v5" : "s60v3";
  return {deviceProfile, opencRuntime, qtRuntime};
}

export function symbianDefaultOptions(
  files: readonly RuntimeContentFile[],
  entryFile: string,
  evidence?: Record<string, {text?: string; bytesBase64?: string; prefixBase64?: string}>,
): SymbianDefaultOptions {
  const file = files.find(item => item.logicalKey === entryFile);
  if (file?.name.toLowerCase().endsWith(".ngage")) {
    return {deviceProfile: "s60v3", rotation: "0"};
  }
  const encoded = evidence?.[entryFile]?.prefixBase64 ?? evidence?.[entryFile]?.bytesBase64;
  if (!encoded) {
    return {deviceProfile: "s60v3", rotation: "0"};
  }
  const detected = detectSymbianSisMetadata(decodeBase64(encoded));
  return {
    deviceProfile: detected.deviceProfile,
    ...(detected.opencRuntime ? {opencRuntime: true} : {}),
    ...(detected.qtRuntime ? {qtRuntime: true} : {}),
    rotation: "0",
  };
}
