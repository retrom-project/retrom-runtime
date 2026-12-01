import {describe, expect, it} from "vitest";
import {detectRenpyEngineFromPaths, parseRenpyMajorVersion, resolveRenpyEngine} from "./engine-detect.js";

describe("Ren'Py engine version detection", () => {
  it("selects renpy8 for Python 3 / Ren'Py 8 layouts", () => {
    expect(detectRenpyEngineFromPaths([
      {path: "game/archive.rpa", size: 1000},
      {path: "game/cache/bytecode-39.rpyb", size: 500},
      {path: "lib/py3-windows-x86_64/python39.dll", size: 500},
    ])).toBe("renpy8");
  });

  it("selects renpy7 for Ren'Py 6.99 / 7.x Python 2.7 layouts", () => {
    expect(detectRenpyEngineFromPaths([
      {path: "game/scripts.rpa", size: 1000},
      {path: "game/cache/bytecode.rpyb", size: 500},
      {path: "lib/windows-i686/python27.dll", size: 500},
    ])).toBe("renpy7");
  });

  it("selects renpy7 for Ren'Py 6.10 Python 2.5 layouts", () => {
    expect(detectRenpyEngineFromPaths([
      {path: "python25.dll", size: 1355776},
      {path: "renpy.code", size: 5696675},
      {path: "game/data.rpa", size: 481301320},
      {path: "game/bytecode.rpyb", size: 271163},
    ])).toBe("renpy7");
  });

  it("parses major version strings from vc_version.py, __init__.py, and script_version.txt", () => {
    expect(parseRenpyMajorVersion("version = '8.3.3.24111502'")).toBe(8);
    expect(parseRenpyMajorVersion("version_tuple = (6, 99, 12, 4, vc_version)")).toBe(6);
    expect(parseRenpyMajorVersion('version = "Ren\'Py 6.10.2e"')).toBe(6);
    expect(parseRenpyMajorVersion("7.4.11\n")).toBe(7);
    expect(parseRenpyMajorVersion("no version")).toBeNull();
  });

  it("honors explicit overrides and falls back to bounded header reads", async () => {
    const py2Files = [{path: "renpy.code", size: 10}, {path: "game/data.rpa", size: 10}];
    expect(await resolveRenpyEngine("renpy8", py2Files)).toBe("renpy8");
    expect(await resolveRenpyEngine("renpy7", [{path: "lib/py3-linux/x", size: 1}])).toBe("renpy7");

    const ambiguous = [{path: "game/archive.rpa", size: 100}, {path: "renpy/vc_version.py", size: 40}];
    const enc = new TextEncoder();
    expect(await resolveRenpyEngine("auto", ambiguous, async () => enc.encode("version = '7.6.3.23091805'"))).toBe("renpy7");
    expect(await resolveRenpyEngine("auto", ambiguous, async () => enc.encode("version = '8.2.1.24030407'"))).toBe("renpy8");
    expect(await resolveRenpyEngine("auto", [{path: "game/script.rpyc", size: 10}])).toBe("renpy8");
  });
});
