import {describe, expect, it} from "vitest";
import {zipSync} from "fflate";
import {extractRuntimeSisPackages, selectEka2l1ExternalFiles, selectInstalledGameUid} from "./runtime-packs.js";

const HASH = "a".repeat(64);
const file = (logicalName: string) => ({logicalName, url: `/${logicalName}`, sha256: HASH, sizeBytes: 16});

describe("eka2l1 runtime packs", () => {
  it("selects rom, optional rpkg, and sorts runtime packs in dependency order", () => {
    const selected = selectEka2l1ExternalFiles([
      file("symbian_qt.zip"),
      file("symbian_s60v5.rpkg"),
      file("symbian_openc.zip"),
      file("symbian_s60v5.rom"),
    ]);
    expect(selected.rom?.logicalName).toBe("symbian_s60v5.rom");
    expect(selected.rpkg?.logicalName).toBe("symbian_s60v5.rpkg");
    expect(selected.runtimePacks.map(p => p.logicalName)).toEqual([
      "symbian_openc.zip",
      "symbian_qt.zip",
    ]);
  });

  it("never misclassifies ROFS zip archives as OpenC or Qt SIS runtime packs or vice versa", () => {
    const selected = selectEka2l1ExternalFiles([
      file("symbian_s60v3_rofs.zip"),
      file("symbian_openc.zip"),
      file("symbian_s60v5_qt.zip"),
      file("symbian_s60v3.rom"),
    ]);
    expect(selected.rom?.logicalName).toBe("symbian_s60v3.rom");
    expect(selected.rpkg?.logicalName).toBe("symbian_s60v3_rofs.zip");
    expect(selected.runtimePacks.map(p => p.logicalName)).toEqual(["symbian_openc.zip", "symbian_s60v5_qt.zip"]);
  });

  it("allows empty external files when SYM.ROM is delivered via SEEKABLE_BLOB", () => {
    const selected = selectEka2l1ExternalFiles([file("symbian_openc.zip")], {requireRom: false});
    expect(selected.rom).toBeNull();
    expect(selected.rpkg).toBeNull();
    expect(selected.runtimePacks.map(p => p.logicalName)).toEqual(["symbian_openc.zip"]);
    expect(selectEka2l1ExternalFiles([], {requireRom: false})).toEqual({rom: null, rpkg: null, runtimePacks: []});
  });

  it("extracts and orders OpenC++ and Qt SIS files from zip archives", () => {
    const opencZip = zipSync({
      "STDCPP_s60_1_7_SS.sis": Uint8Array.of(3),
      "openc_ssl_s60_1_7_SS.sis": Uint8Array.of(2),
      "pips_s60_1_7_SS.sis": Uint8Array.of(1),
      "__MACOSX/._pips.sis": Uint8Array.of(9),
      "readme.txt": Uint8Array.of(8),
    });
    const qtZip = zipSync({
      "QT/qtwebkit.sis": Uint8Array.of(6),
      "QT/qtmobility.sis": Uint8Array.of(5),
      "QT/qt.sis": Uint8Array.of(4),
      "QT/qmlviewer.sis": Uint8Array.of(7),
    });
    const ordered = extractRuntimeSisPackages([
      {logicalName: "symbian_qt.zip", bytes: qtZip},
      {logicalName: "symbian_openc.zip", bytes: opencZip},
    ]);
    expect(ordered.map(s => s.name)).toEqual([
      "pips_s60_1_7_SS.sis",
      "openc_ssl_s60_1_7_SS.sis",
      "STDCPP_s60_1_7_SS.sis",
      "QT/qt.sis",
      "QT/qtmobility.sis",
      "QT/qtwebkit.sis",
      "QT/qmlviewer.sis",
    ]);
  });

  it("picks the newly installed game UID instead of runtime helper apps", () => {
    const before = [
      {uid: 0x10001000, drive: "Z", hidden: false},
      {uid: 0x20021317, drive: "C", hidden: false}, // qmlviewer
    ];
    const after = [
      ...before,
      {uid: 0x200455b4, drive: "E", hidden: false}, // game
    ];
    expect(selectInstalledGameUid(before, after)).toBe(0x200455b4);
    expect(selectInstalledGameUid(after, after)).toBe(0);
  });
});
