import {describe, expect, it} from "vitest";
import {findIso9660Entry, identifyPS2RegionFromSystemCnf, parseIso9660Pvd} from "./ps2.js";

describe("PS2 disc SYSTEM.CNF identification", () => {
  it("distinguishes Mainland China (SCCS/SLCS) releases from standard PS2 serials", () => {
    expect(identifyPS2RegionFromSystemCnf("BOOT2 = cdrom0:\\SCCS_400.01;1\nVER = 1.00\nVMODE = NTSC\n")).toBe("CN");
    expect(identifyPS2RegionFromSystemCnf("BOOT2 = cdrom0:\\SCCS_600.02;1\r\n")).toBe("CN");
    expect(identifyPS2RegionFromSystemCnf("BOOT2=cdrom0:\\SLCS_400.99;1\n")).toBe("CN");
    expect(identifyPS2RegionFromSystemCnf("BOOT2 = cdrom0:\\SUBDIR\\SCCS_400.05;1\n")).toBe("CN");
    expect(identifyPS2RegionFromSystemCnf("BOOT2 = cdrom0:\\SLPM_664.19;1\n")).toBe("STANDARD");
    expect(identifyPS2RegionFromSystemCnf("BOOT2 = cdrom0:\\SLUS_214.60;1\n")).toBe("STANDARD");
    expect(identifyPS2RegionFromSystemCnf("BOOT2 = cdrom0:\\SCAJ_200.28;1\n")).toBe("STANDARD");
    expect(identifyPS2RegionFromSystemCnf("BOOT2 = cdrom0:\\PBPX_952.01;1\n")).toBe("STANDARD");
    expect(identifyPS2RegionFromSystemCnf("BOOT = cdrom:\\SLUS_001.23;1\n")).toBeNull();
    expect(identifyPS2RegionFromSystemCnf("")).toBeNull();
  });

  it("parses ISO-9660 Primary Volume Descriptors and locates SYSTEM.CNF in the root directory", () => {
    const pvd = new Uint8Array(2048);
    pvd[0] = 0x01;
    pvd.set(new TextEncoder().encode("CD001"), 1);
    pvd[156] = 34;
    const pvdView = new DataView(pvd.buffer);
    pvdView.setUint32(158, 22, true);
    pvdView.setUint32(166, 2048, true);
    expect(parseIso9660Pvd(pvd)).toEqual({rootLba: 22, rootSize: 2048});
    expect(parseIso9660Pvd(new Uint8Array(2048))).toBeNull();

    const dir = new Uint8Array(2048);
    const dirView = new DataView(dir.buffer);
    // Entry 1: "."
    dir[0] = 34;
    dir[32] = 1;
    dir[33] = 0;
    // Entry 2: "SYSTEM.CNF;1"
    const name = new TextEncoder().encode("SYSTEM.CNF;1");
    const recLen = 33 + name.length + ((33 + name.length) % 2);
    dir[34] = recLen;
    dirView.setUint32(34 + 2, 105, true);
    dirView.setUint32(34 + 10, 64, true);
    dir[34 + 32] = name.length;
    dir.set(name, 34 + 33);
    expect(findIso9660Entry(dir, "SYSTEM.CNF")).toEqual({lba: 105, size: 64});
    expect(findIso9660Entry(dir, "MISSING.CNF")).toBeNull();
  });
});
