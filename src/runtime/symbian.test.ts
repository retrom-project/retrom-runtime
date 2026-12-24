import {describe, expect, it} from "vitest";
import {zlibSync} from "fflate";
import {detectSymbianSisMetadata, symbianDefaultOptions} from "./symbian.js";

function u32le(...values: number[]): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  values.forEach((v, i) => view.setUint32(i * 4, v >>> 0, true));
  return out;
}

function fakeSis(controllerUids: number[]): Uint8Array {
  const header = u32le(0x10201a7a, 0, 0, 0);
  const body = zlibSync(u32le(0x00000001, 0x00000002, ...controllerUids, 0, 0));
  const combined = new Uint8Array(header.length + body.length);
  combined.set(header, 0);
  combined.set(body, header.length);
  return combined;
}

describe("symbian SIS metadata detection", () => {
  it("detects S60v5 touch-only packages and Qt/OpenC++ dependencies", () => {
    const s60v5Qt = fakeSis([0x1028315f, 0x2001e61c]);
    expect(detectSymbianSisMetadata(s60v5Qt)).toEqual({
      deviceProfile: "s60v5",
      opencRuntime: true,
      qtRuntime: true,
    });
  });

  it("defaults S60v3 packages to s60v3 and detects PIPS/OpenC++ dependency", () => {
    const s60v3Pips = fakeSis([0x101f7961, 0x20009a80]);
    expect(detectSymbianSisMetadata(s60v3Pips)).toEqual({
      deviceProfile: "s60v3",
      opencRuntime: true,
      qtRuntime: false,
    });
  });

  it("maps evidence into default runtime options and falls back cleanly without evidence", () => {
    const sis = fakeSis([0x1028315f]);
    const files = [{logicalKey: "game.sisx", name: "game.sisx", sha256: "a".repeat(64), sizeBytes: sis.length}];
    expect(symbianDefaultOptions(files, "game.sisx", {
      "game.sisx": {prefixBase64: Buffer.from(sis).toString("base64")},
    })).toEqual({deviceProfile: "s60v5", rotation: "0"});
    expect(symbianDefaultOptions(files, "game.sisx")).toEqual({deviceProfile: "s60v3", rotation: "0"});
  });
});
