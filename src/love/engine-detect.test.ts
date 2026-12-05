import {describe, expect, it, vi} from "vitest";
import {zipSync} from "fflate";
import {
  parseLoveConfBytes,
  parseLoveMajorVersion,
  resolveLoveEngine,
  stripLuaComments,
  type LoveManifestEntry,
} from "./engine-detect.js";

const enc = new TextEncoder();

function sliceReader(files: Record<string, Uint8Array>) {
  return vi.fn(async (path: string, offset: number, length: number) => {
    const data = files[path];
    if (!data) {throw new Error(`MISSING:${path}`);}
    return data.slice(offset, offset + length);
  });
}

describe("LÖVE engine version detection", () => {
  it("strips Lua line comments and block comments without breaking strings", () => {
    const src = [
      '-- t.version = "12.0"',
      "--[[",
      '  t.version = "12.1"',
      "]]",
      "--[=[",
      '  t.version = "12.2" ]] still comment',
      "]=]",
      't.window.title = "Game -- 12.0"',
      't.version = "11.5" -- trailing comment 12.0',
    ].join("\n");
    const stripped = stripLuaComments(src);
    expect(stripped).toContain('t.window.title = "Game -- 12.0"');
    expect(stripped).toContain('t.version = "11.5"');
    expect(stripped).not.toContain('"12.1"');
    expect(stripped).not.toContain('"12.2"');
  });

  it("parses LÖVE major version from conf.lua assignments", () => {
    expect(parseLoveMajorVersion('function love.conf(t)\n  t.version = "12.0"\nend')).toBe(12);
    expect(parseLoveMajorVersion("function love.conf(t)\n  t.version = '12.1'\nend")).toBe(12);
    expect(parseLoveMajorVersion('function love.conf(cfg)\n  cfg.version = "12.0.0"\nend')).toBe(12);
    expect(parseLoveMajorVersion("function love.conf(t)\n  t.version = [[12.0]]\nend")).toBe(12);
    expect(parseLoveMajorVersion('function love.conf(t)\n  t.version = "11.5"\nend')).toBe(11);
    expect(parseLoveMajorVersion('function love.conf(t)\n  t.version = "11.4"\nend')).toBe(11);
    expect(parseLoveMajorVersion("function love.conf(t)\n  t.window.title = 'Demo 12.0'\nend")).toBeNull();
    expect(parseLoveMajorVersion('-- t.version = "12.0"\nfunction love.conf(t)\nend')).toBeNull();
    expect(parseLoveMajorVersion('--[[ t.version = "12.0" ]]\nfunction love.conf(t)\n  t.version = "11.5"\nend')).toBe(11);
    expect(parseLoveMajorVersion('--[=[ t.version = "12.0" ]=]\nfunction love.conf(t)\nend')).toBeNull();
  });

  it("returns null for precompiled LuaJIT and Lua bytecode headers", () => {
    expect(parseLoveConfBytes(new Uint8Array([0x1b, 0x4c, 0x4a, 0x01, 0x00]))).toBeNull();
    expect(parseLoveConfBytes(new Uint8Array([0x1b, 0x4c, 0x4a, 0x02, 0x00]))).toBeNull();
    expect(parseLoveConfBytes(new Uint8Array([0x1b, 0x4c, 0x75, 0x61, 0x51]))).toBeNull();
    // UTF-8 BOM before valid conf.lua
    const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('function love.conf(t)\n  t.version = "12.0"\nend')]);
    expect(parseLoveConfBytes(bomBytes)).toBe(12);
  });

  it("honors explicit love11 and love12 overrides without reading project files", async () => {
    const readRange = vi.fn();
    const files: LoveManifestEntry[] = [{path: "conf.lua", sizeBytes: 64}, {path: "main.lua", sizeBytes: 64}];
    expect(await resolveLoveEngine("love11", files, readRange)).toBe("love11");
    expect(await resolveLoveEngine("love12", files, readRange)).toBe("love12");
    expect(readRange).not.toHaveBeenCalled();
  });

  it("detects love12 vs love11 from root conf.lua (case-insensitive, bounded <= 8 KiB)", async () => {
    const largeConf = `${" ".repeat(100)}function love.conf(t)\n  t.version = "12.0"\nend\n${"-- pad\n".repeat(2000)}`;
    const bytes12 = enc.encode(largeConf);
    const reader12 = sliceReader({"CONF.LUA": bytes12});
    const engine12 = await resolveLoveEngine(
      "auto",
      [{path: "CONF.LUA", sizeBytes: bytes12.byteLength}, {path: "main.lua", sizeBytes: 32}],
      reader12,
    );
    expect(engine12).toBe("love12");
    expect(reader12).toHaveBeenCalledWith("CONF.LUA", 0, 8192);

    const bytes11 = enc.encode('function love.conf(t)\n  t.version = "11.5"\nend');
    expect(await resolveLoveEngine(
      "auto",
      [{path: "conf.lua", sizeBytes: bytes11.byteLength}, {path: "main.lua", sizeBytes: 32}],
      sliceReader({"conf.lua": bytes11}),
    )).toBe("love11");

    // Precompiled LuaJIT conf.lua falls back safely to love11
    const ljBytes = new Uint8Array([0x1b, 0x4c, 0x4a, 0x02, 0x0a, 0x00]);
    expect(await resolveLoveEngine(
      "auto",
      [{path: "conf.lua", sizeBytes: ljBytes.byteLength}, {path: "main.lua", sizeBytes: 32}],
      sliceReader({"conf.lua": ljBytes}),
    )).toBe("love11");

    // Omitted conf.lua or nested sub/conf.lua defaults to love11
    const subBytes = enc.encode('function love.conf(t)\n  t.version = "12.0"\nend');
    const subReader = sliceReader({"sub/conf.lua": subBytes});
    expect(await resolveLoveEngine(
      "auto",
      [{path: "sub/conf.lua", sizeBytes: subBytes.byteLength}, {path: "main.lua", sizeBytes: 32}],
      subReader,
    )).toBe("love11");
    expect(subReader).not.toHaveBeenCalled();
  });

  it("detects love12 vs love11 inside a single root .love archive (STORE and DEFLATE)", async () => {
    const storeLove = zipSync({
      "main.lua": [enc.encode("function love.draw() end"), {level: 0}],
      "CONF.LUA": [enc.encode('function love.conf(t)\n  t.version = "12.1"\nend'), {level: 0}],
    });
    expect(await resolveLoveEngine(
      "auto",
      [{path: "Demo.LOVE", sizeBytes: storeLove.byteLength}],
      sliceReader({"Demo.LOVE": storeLove}),
    )).toBe("love12");

    const deflateLove = zipSync({
      "main.lua": [enc.encode("function love.draw() end"), {level: 6}],
      "conf.lua": [enc.encode('function love.conf(t)\n  t.version = "12.0"\nend'), {level: 6}],
    });
    expect(await resolveLoveEngine(
      "auto",
      [{path: "game.love", sizeBytes: deflateLove.byteLength}],
      sliceReader({"game.love": deflateLove}),
    )).toBe("love12");

    const love11Zip = zipSync({
      "main.lua": [enc.encode("function love.draw() end"), {level: 6}],
      "conf.lua": [enc.encode('function love.conf(t)\n  t.version = "11.5"\nend'), {level: 6}],
    });
    expect(await resolveLoveEngine(
      "auto",
      [{path: "game.love", sizeBytes: love11Zip.byteLength}],
      sliceReader({"game.love": love11Zip}),
    )).toBe("love11");

    const noConfZip = zipSync({
      "main.lua": [enc.encode("function love.draw() end"), {level: 0}],
    });
    expect(await resolveLoveEngine(
      "auto",
      [{path: "game.love", sizeBytes: noConfZip.byteLength}],
      sliceReader({"game.love": noConfZip}),
    )).toBe("love11");

    // Corrupt .love falls back safely to love11
    const corrupt = new Uint8Array(64).fill(0x42);
    expect(await resolveLoveEngine(
      "auto",
      [{path: "broken.love", sizeBytes: corrupt.byteLength}],
      sliceReader({"broken.love": corrupt}),
    )).toBe("love11");
  });
});
