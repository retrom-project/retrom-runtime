import {describe, expect, it, vi} from "vitest";
import {kirikiriOptionResourcePe, kirikiriXoptPe} from "../../tests/kirikiri-embedded-options-fixture.js";
import {kirikiriPe} from "../../tests/kirikiri-version-pe-fixture.js";
import {parseKirikiriDebugWinOption, resolveKirikiriEmbeddedArguments} from "./embedded-options.js";

const encoder = new TextEncoder();

function file(path: string, bytes: Uint8Array | string) {
  const data = typeof bytes === "string" ? encoder.encode(bytes) : bytes;
  return {
    path,
    reader: {
      sizeBytes: data.length,
      readInto: vi.fn(async (offset: number, target: Uint8Array) => {
        const part = data.subarray(offset, offset + target.length);
        target.set(part);
        return part.length;
      }),
    },
  };
}

describe("KiriKiri embedded debugwin option parsing", () => {
  it("decodes Kirikiri hex-escaped, quoted, unquoted, and bare debugwin options while ignoring other keys", () => {
    expect(parseKirikiriDebugWinOption(encoder.encode(
      'readencoding="Shift_JIS"\ndebugwin="\\x6E\\x6F"\nhkupdaterect=""\nsteam=yes\n',
    ))).toBe("no");
    expect(parseKirikiriDebugWinOption(encoder.encode('debugwin="no"\r\n'))).toBe("no");
    expect(parseKirikiriDebugWinOption(encoder.encode("debugwin='yes'\n"))).toBe("yes");
    expect(parseKirikiriDebugWinOption(encoder.encode("debugwin=no\n"))).toBe("no");
    expect(parseKirikiriDebugWinOption(encoder.encode("debugwin=\\x6E\\x6F\n"))).toBe("no");
    expect(parseKirikiriDebugWinOption(encoder.encode("debugwin\n"))).toBe("yes");
    expect(parseKirikiriDebugWinOption(encoder.encode(";debugwin=\"no\"\nsteam=yes\n"))).toBeNull();
    expect(parseKirikiriDebugWinOption(encoder.encode('debugwin="unknown"\n'))).toBeNull();
  });

  it("handles UTF-8 and UTF-16LE BOMs and obeys first-match ordering", () => {
    const utf8Bom = Uint8Array.from([0xef, 0xbb, 0xbf, ...encoder.encode('debugwin="no"\ndebugwin="yes"\n')]);
    expect(parseKirikiriDebugWinOption(utf8Bom)).toBe("no");
    const utf16Text = 'debugwin="no"\r\n';
    const utf16Bom = Uint8Array.from([
      0xff, 0xfe, ...Array.from(utf16Text).flatMap(c => [c.charCodeAt(0) & 255, c.charCodeAt(0) >>> 8]),
    ]);
    expect(parseKirikiriDebugWinOption(utf16Bom)).toBe("no");
  });
});

describe("KiriKiri embedded -debugwin resolution", () => {
  it.each([false, true])("extracts -debugwin=no from Kirikiri Z TEXT/#139 resource (PE64=%s)", async pe64 => {
    const exe = file("nekopara_extra.exe", kirikiriOptionResourcePe(
      'readencoding="Shift_JIS"\ndebugwin="\\x6E\\x6F"\nsteam=yes\n',
      {pe64, extraText141: '[{"debugwin":"yes"}]'},
    ));
    expect(await resolveKirikiriEmbeddedArguments([], [exe])).toEqual(["-debugwin=no"]);
  });

  it("extracts -debugwin=no from Kirikiri 2 XOPT_EMBED_AREA_ PE overlay", async () => {
    const exe = file("game.exe", kirikiriXoptPe('debugwin="\\x6E\\x6F"\r\nhkupdaterect=""\r\n'));
    expect(await resolveKirikiriEmbeddedArguments([], [exe])).toEqual(["-debugwin=no"]);
  });

  it("extracts -debugwin=no from root .cf config and prioritizes .cf over .exe", async () => {
    const cf = file("game.cf", '; comment\r\ndatapath="\\x61"\r\ndebugwin="\\x6E\\x6F"\r\n');
    const exe = file("game.exe", kirikiriOptionResourcePe('debugwin="yes"\n'));
    expect(await resolveKirikiriEmbeddedArguments([], [exe, cf])).toEqual(["-debugwin=no"]);
    expect(exe.reader.readInto).not.toHaveBeenCalled();
  });

  it("skips inspection when explicit engineArguments already specify -debugwin", async () => {
    const exe = file("game.exe", kirikiriOptionResourcePe('debugwin="no"\n'));
    const cf = file("game.cf", 'debugwin="no"\n');
    for (const args of [["-debugwin=yes"], ["-DEBUGWIN=no"], ["-debugwin"]]) {
      expect(await resolveKirikiriEmbeddedArguments(args, [exe, cf])).toEqual([]);
    }
    expect(exe.reader.readInto).not.toHaveBeenCalled();
    expect(cf.reader.readInto).not.toHaveBeenCalled();
  });

  it("ignores nested .exe/.cf files, helper executables without options, and empty XOPT areas", async () => {
    const nestedExe = file("sub/game.exe", kirikiriOptionResourcePe('debugwin="no"\n'));
    const nestedCf = file("sub/game.cf", 'debugwin="no"\n');
    const helper = file("check.exe", kirikiriPe("Helper Tool"));
    const emptyXopt = file("empty.exe", kirikiriXoptPe(""));
    expect(await resolveKirikiriEmbeddedArguments([], [nestedExe, nestedCf, helper, emptyXopt])).toEqual([]);
    expect(nestedExe.reader.readInto).not.toHaveBeenCalled();
    expect(nestedCf.reader.readInto).not.toHaveBeenCalled();

    const realExe = file("main.exe", kirikiriXoptPe('debugwin="\\x6E\\x6F"\n'));
    expect(await resolveKirikiriEmbeddedArguments([], [helper, emptyXopt, realExe])).toEqual(["-debugwin=no"]);
  });

  it("requires multiple embedded sources in the same layer to agree", async () => {
    const noExe = file("a.exe", kirikiriOptionResourcePe('debugwin="no"\n'));
    const yesExe = file("b.exe", kirikiriOptionResourcePe('debugwin="yes"\n'));
    expect(await resolveKirikiriEmbeddedArguments([], [noExe, yesExe])).toEqual([]);
    expect(await resolveKirikiriEmbeddedArguments([], [noExe, file("c.exe", kirikiriOptionResourcePe('debugwin="\\x6E\\x6F"\n'))]))
      .toEqual(["-debugwin=no"]);

    const noCf = file("a.cf", 'debugwin="no"\n');
    const yesCf = file("b.cf", 'debugwin="yes"\n');
    expect(await resolveKirikiriEmbeddedArguments([], [noCf, yesCf, noExe])).toEqual([]);
  });

  it("falls back safely on malformed PE, oversized files, read errors, and propagates cancellation", async () => {
    const badPe = kirikiriOptionResourcePe('debugwin="no"\n');
    new DataView(badPe.buffer).setUint32(0x80, 0, true);
    expect(await resolveKirikiriEmbeddedArguments([], [file("bad.exe", badPe)])).toEqual([]);

    const broken = file("broken.exe", kirikiriOptionResourcePe('debugwin="no"\n'));
    broken.reader.readInto.mockRejectedValue(new Error("io failed"));
    expect(await resolveKirikiriEmbeddedArguments([], [broken])).toEqual([]);

    const abort = new AbortController();
    const cancelled = file("cancel.exe", kirikiriOptionResourcePe('debugwin="no"\n'));
    cancelled.reader.readInto.mockImplementation(async () => {
      abort.abort();
      throw abort.signal.reason;
    });
    await expect(resolveKirikiriEmbeddedArguments([], [cancelled], abort.signal)).rejects.toMatchObject({name: "AbortError"});
  });
});
