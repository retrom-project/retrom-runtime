import {describe, expect, it} from "vitest";
import {createPluginBuffer} from "./plugin-buffer.js";

describe("plugin Buffer compatibility shim", () => {
  const Buf = createPluginBuffer();

  it("supports utf8, base64, base64url, hex, latin1, and utf16le roundtrips", () => {
    const utf8 = Buf.from("触手で洗脳R / 测试", "utf8");
    expect(Buf.isBuffer(utf8)).toBe(true);
    expect(utf8 instanceof Uint8Array).toBe(true);
    expect(utf8.toString("utf8")).toBe("触手で洗脳R / 测试");

    const b64 = utf8.toString("base64");
    expect(Buf.from(b64, "base64").toString("utf8")).toBe("触手で洗脳R / 测试");
    expect(Buf.from(utf8.toString("base64url"), "base64url").equals(utf8)).toBe(true);

    const hex = utf8.toString("hex");
    expect(Buf.from(hex, "hex").equals(utf8)).toBe(true);

    const latin1 = Buf.from([0x00, 0x41, 0xff]);
    expect(Buf.from(latin1.toString("latin1"), "latin1").equals(latin1)).toBe(true);

    const u16 = Buf.from("ABC", "utf16le");
    expect(Array.from(u16)).toEqual([65, 0, 66, 0, 67, 0]);
    expect(u16.toString("utf16le")).toBe("ABC");
  });

  it("supports legacy Buffer(...) / new Buffer(...) calls, alloc, concat, copy, write, and integer IO", () => {
    const legacy = new Buf("aGVsbG8=", "base64");
    expect(Buf.isBuffer(legacy)).toBe(true);
    expect(legacy.toString()).toBe("hello");
    expect(Buf(4).length).toBe(4);

    const filled = Buf.alloc(5, "ab");
    expect(filled.toString()).toBe("ababa");

    const joined = Buf.concat([Buf.from("foo"), Buf.from("bar")]);
    expect(joined.toString()).toBe("foobar");
    expect(joined.slice(1, 4).toString()).toBe("oob");

    const dst = Buf.alloc(6);
    expect(dst.write("hi", 1)).toBe(2);
    expect(Buf.from("XY").copy(dst, 3)).toBe(2);
    expect(dst.toString("latin1")).toBe("\x00hiXY\x00");

    const num = Buf.alloc(8);
    num.writeUInt16LE(0x1234, 0);
    num.writeUInt16BE(0x5678, 2);
    num.writeUInt32LE(0xdeadbeef, 4);
    expect(num.readUInt16LE(0)).toBe(0x1234);
    expect(num.readUInt16BE(2)).toBe(0x5678);
    expect(num.readUInt32LE(4)).toBe(0xdeadbeef);
    expect(Buf.byteLength("你好", "utf8")).toBe(6);
  });
});
