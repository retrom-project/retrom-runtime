/** Bounded pure-JS Buffer compatibility shim for MV/MZ desktop plugins; never exposes Node process. */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");
const BUFFER_BRAND = Symbol("retrom.plugin.Buffer");
const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_DECODE = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {B64_DECODE[B64_ALPHABET.charCodeAt(i)] = i;}

type BufferEncoding = "utf8" | "utf-8" | "base64" | "base64url" | "hex" | "latin1" | "binary" | "ascii" | "utf16le" | "ucs2" | "ucs-2";

function normalizeEncoding(encoding?: unknown): BufferEncoding {
  if (encoding === undefined || encoding === null || encoding === "") {return "utf8";}
  const lower = String(encoding).toLowerCase();
  if (lower === "utf8" || lower === "utf-8" || lower === "base64" || lower === "base64url" ||
    lower === "hex" || lower === "latin1" || lower === "binary" || lower === "ascii" ||
    lower === "utf16le" || lower === "ucs2" || lower === "ucs-2") {return lower;}
  throw new TypeError(`Unknown encoding: ${String(encoding)}`);
}

function decodeBase64(input: string, urlSafe: boolean): Uint8Array {
  let clean = input.replace(/\s+/gu, "");
  if (urlSafe) {clean = clean.replace(/-/gu, "+").replace(/_/gu, "/");}
  clean = clean.replace(/=+$/u, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let pos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_DECODE[clean.charCodeAt(i)] ?? -1;
    const b = i + 1 < clean.length ? (B64_DECODE[clean.charCodeAt(i + 1)] ?? -1) : 0;
    const c = i + 2 < clean.length ? (B64_DECODE[clean.charCodeAt(i + 2)] ?? -1) : 0;
    const d = i + 3 < clean.length ? (B64_DECODE[clean.charCodeAt(i + 3)] ?? -1) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) {break;}
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[pos++] = (n >>> 16) & 0xff;
    if (i + 2 < clean.length) {out[pos++] = (n >>> 8) & 0xff;}
    if (i + 3 < clean.length) {out[pos++] = n & 0xff;}
  }
  return pos === out.length ? out : out.subarray(0, pos);
}

function encodeBase64(bytes: Uint8Array, urlSafe: boolean): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const n = (a << 16) | (b << 8) | c;
    parts.push(
      B64_ALPHABET[(n >>> 18) & 63]!,
      B64_ALPHABET[(n >>> 12) & 63]!,
      i + 1 < bytes.length ? B64_ALPHABET[(n >>> 6) & 63]! : "=",
      i + 2 < bytes.length ? B64_ALPHABET[n & 63]! : "=",
    );
  }
  const base64 = parts.join("");
  return urlSafe ? base64.replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "") : base64;
}

function encodeString(value: string, encoding: BufferEncoding): Uint8Array {
  if (encoding === "utf8" || encoding === "utf-8") {return textEncoder.encode(value);}
  if (encoding === "hex") {
    const clean = value.length % 2 === 0 ? value : value.slice(0, -1);
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) {
      const byte = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
      if (Number.isNaN(byte)) {return out.subarray(0, i);}
      out[i] = byte;
    }
    return out;
  }
  if (encoding === "base64" || encoding === "base64url") {
    return decodeBase64(value, encoding === "base64url");
  }
  if (encoding === "utf16le" || encoding === "ucs2" || encoding === "ucs-2") {
    const out = new Uint8Array(value.length * 2);
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      out[i * 2] = code & 0xff;
      out[i * 2 + 1] = code >>> 8;
    }
    return out;
  }
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) {out[i] = value.charCodeAt(i) & 0xff;}
  return out;
}

function decodeBytes(bytes: Uint8Array, encoding: BufferEncoding): string {
  if (encoding === "utf8" || encoding === "utf-8") {return textDecoder.decode(bytes);}
  if (encoding === "hex") {
    let out = "";
    for (let i = 0; i < bytes.length; i++) {out += bytes[i]!.toString(16).padStart(2, "0");}
    return out;
  }
  if (encoding === "base64" || encoding === "base64url") {
    return encodeBase64(bytes, encoding === "base64url");
  }
  if (encoding === "utf16le" || encoding === "ucs2" || encoding === "ucs-2") {
    const chars: string[] = [];
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      chars.push(String.fromCharCode(bytes[i]! | (bytes[i + 1]! << 8)));
    }
    return chars.join("");
  }
  const chars: string[] = [];
  const mask = encoding === "ascii" ? 0x7f : 0xff;
  for (let i = 0; i < bytes.length; i++) {chars.push(String.fromCharCode(bytes[i]! & mask));}
  return chars.join("");
}

function isArrayBufferLike(value: unknown): value is ArrayBufferLike {
  return value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer);
}

function isSerializedBuffer(value: unknown): value is {type: "Buffer"; data: number[]} {
  return Boolean(value && typeof value === "object" && "type" in value && value.type === "Buffer" &&
    "data" in value && Array.isArray(value.data));
}

export function createPluginBuffer() {
  class PluginBuffer extends Uint8Array {
    readonly [BUFFER_BRAND] = true;

    override toString(encoding?: string, start?: number, end?: number): string {
      const slice = start === undefined && end === undefined ? this : this.subarray(start ?? 0, end ?? this.length);
      return decodeBytes(slice, normalizeEncoding(encoding));
    }

    override slice(start?: number, end?: number): PluginBuffer {
      return bufferFrom(Uint8Array.prototype.subarray.call(this, start, end));
    }

    override subarray(start?: number, end?: number): PluginBuffer {
      const sub = Uint8Array.prototype.subarray.call(this, start, end);
      return wrapBytes(sub.buffer, sub.byteOffset, sub.byteLength);
    }

    copy(target: Uint8Array, targetStart = 0, sourceStart = 0, sourceEnd = this.length): number {
      const slice = Uint8Array.prototype.subarray.call(this, sourceStart, sourceEnd);
      const count = Math.min(slice.length, Math.max(0, target.length - targetStart));
      target.set(slice.subarray(0, count), targetStart);
      return count;
    }

    write(value: string, offsetOrEncoding?: number | string, lengthOrEncoding?: number | string, encoding?: string): number {
      let offset = 0, maxLength = this.length, enc: BufferEncoding = "utf8";
      if (typeof offsetOrEncoding === "string") {enc = normalizeEncoding(offsetOrEncoding);}
      else if (typeof offsetOrEncoding === "number") {
        offset = offsetOrEncoding;
        if (typeof lengthOrEncoding === "string") {enc = normalizeEncoding(lengthOrEncoding);}
        else if (typeof lengthOrEncoding === "number") {maxLength = lengthOrEncoding; enc = normalizeEncoding(encoding);}
      }
      const bytes = encodeString(String(value), enc);
      const count = Math.min(bytes.length, maxLength, Math.max(0, this.length - offset));
      this.set(bytes.subarray(0, count), offset);
      return count;
    }

    equals(other: Uint8Array): boolean {
      if (!(other instanceof Uint8Array) || other.length !== this.length) {return false;}
      for (let i = 0; i < this.length; i++) {if (this[i] !== other[i]) {return false;}}
      return true;
    }

    compare(other: Uint8Array): number {
      const limit = Math.min(this.length, other.length);
      for (let i = 0; i < limit; i++) {
        if (this[i]! !== other[i]!) {return this[i]! < other[i]! ? -1 : 1;}
      }
      return this.length === other.length ? 0 : this.length < other.length ? -1 : 1;
    }

    toJSON() {return {type: "Buffer", data: Array.from(this)};}

    readUInt8(offset = 0) {return this[offset]!;}
    readInt8(offset = 0) {const v = this[offset]!; return v > 127 ? v - 256 : v;}
    readUInt16LE(offset = 0) {return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint16(offset, true);}
    readUInt16BE(offset = 0) {return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint16(offset, false);}
    readUInt32LE(offset = 0) {return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint32(offset, true);}
    readUInt32BE(offset = 0) {return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint32(offset, false);}
    readInt32LE(offset = 0) {return new DataView(this.buffer, this.byteOffset, this.byteLength).getInt32(offset, true);}
    readInt32BE(offset = 0) {return new DataView(this.buffer, this.byteOffset, this.byteLength).getInt32(offset, false);}
    writeUInt8(value: number, offset = 0) {this[offset] = value & 0xff; return offset + 1;}
    writeUInt16LE(value: number, offset = 0) {new DataView(this.buffer, this.byteOffset, this.byteLength).setUint16(offset, value, true); return offset + 2;}
    writeUInt16BE(value: number, offset = 0) {new DataView(this.buffer, this.byteOffset, this.byteLength).setUint16(offset, value, false); return offset + 2;}
    writeUInt32LE(value: number, offset = 0) {new DataView(this.buffer, this.byteOffset, this.byteLength).setUint32(offset, value, true); return offset + 4;}
    writeUInt32BE(value: number, offset = 0) {new DataView(this.buffer, this.byteOffset, this.byteLength).setUint32(offset, value, false); return offset + 4;}
  }

  function wrapBytes(buffer: ArrayBufferLike, byteOffset: number, byteLength: number): PluginBuffer {
    const view = new Uint8Array(buffer, byteOffset, byteLength);
    Object.setPrototypeOf(view, PluginBuffer.prototype);
    Object.defineProperty(view, BUFFER_BRAND, {value: true, enumerable: false});
    return view as PluginBuffer;
  }

  function copyBytes(bytes: Uint8Array): PluginBuffer {
    const out = new PluginBuffer(bytes.length);
    out.set(bytes);
    return out;
  }

  function bufferFrom(value: unknown, offsetOrEncoding?: number | string, length?: number): PluginBuffer {
    if (typeof value === "string") {
      return copyBytes(encodeString(value, normalizeEncoding(offsetOrEncoding)));
    }
    if (isArrayBufferLike(value)) {
      const byteOffset = typeof offsetOrEncoding === "number" ? offsetOrEncoding : 0;
      const byteLength = typeof length === "number" ? length : value.byteLength - byteOffset;
      return wrapBytes(value, byteOffset, byteLength);
    }
    if (ArrayBuffer.isView(value)) {
      return copyBytes(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    }
    if (isSerializedBuffer(value)) {
      return bufferFrom(value.data);
    }
    if (Array.isArray(value) || (value && typeof value === "object" && Symbol.iterator in value)) {
      const arr = Array.from(value as Iterable<number>);
      const out = new PluginBuffer(arr.length);
      for (let i = 0; i < arr.length; i++) {out[i] = Number(arr[i]) & 0xff;}
      return out;
    }
    throw new TypeError("The first argument must be of type string, Buffer, ArrayBuffer, Array, or Array-like Object.");
  }

  function alloc(size: number, fill?: number | string | Uint8Array, encoding?: string): PluginBuffer {
    const length = Math.max(0, Math.trunc(Number(size) || 0));
    const out = new PluginBuffer(length);
    if (fill !== undefined && length > 0) {
      if (typeof fill === "number") {out.fill(fill & 0xff);}
      else {
        const pattern = typeof fill === "string" ? encodeString(fill, normalizeEncoding(encoding)) : fill;
        if (pattern.length > 0) {
          for (let i = 0; i < length; i += pattern.length) {
            out.set(pattern.subarray(0, Math.min(pattern.length, length - i)), i);
          }
        }
      }
    }
    return out;
  }

  function concat(list: ReadonlyArray<Uint8Array>, totalLength?: number): PluginBuffer {
    let total = totalLength ?? 0;
    if (totalLength === undefined) {
      for (const item of list) {total += item.length;}
    }
    const out = new PluginBuffer(Math.max(0, total));
    let offset = 0;
    for (const item of list) {
      if (offset >= out.length) {break;}
      const count = Math.min(item.length, out.length - offset);
      out.set(item.subarray(0, count), offset);
      offset += count;
    }
    return out;
  }

  function isBuffer(value: unknown): value is PluginBuffer {
    return Boolean(value && typeof value === "object" && BUFFER_BRAND in value);
  }

  function isEncoding(value: unknown): boolean {
    try {normalizeEncoding(value); return typeof value === "string" && value.length > 0;}
    catch {return false;}
  }

  function byteLength(value: string | ArrayBufferView | ArrayBuffer, encoding?: string): number {
    if (typeof value === "string") {return encodeString(value, normalizeEncoding(encoding)).byteLength;}
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {return value.byteLength;}
    throw new TypeError("Invalid Buffer.byteLength argument");
  }

  // Legacy MV plugins (e.g. MakeScreenCapture, stbvorbis_asm) call `new Buffer(x)` or `Buffer(x)` directly.
  function BufferCompat(arg: unknown, encodingOrOffset?: number | string, length?: number): PluginBuffer {
    if (typeof arg === "number") {return alloc(arg);}
    return bufferFrom(arg, encodingOrOffset, length);
  }
  Object.setPrototypeOf(BufferCompat, PluginBuffer);
  BufferCompat.prototype = PluginBuffer.prototype;
  Object.assign(BufferCompat, {
    from: bufferFrom,
    alloc,
    allocUnsafe: alloc,
    allocUnsafeSlow: alloc,
    concat,
    isBuffer,
    isEncoding,
    byteLength,
    compare: (a: Uint8Array, b: Uint8Array) => bufferFrom(a).compare(b),
  });
  return BufferCompat as unknown as {
    (arg: unknown, encodingOrOffset?: number | string, length?: number): PluginBuffer;
    new (arg: unknown, encodingOrOffset?: number | string, length?: number): PluginBuffer;
    prototype: PluginBuffer;
    from: typeof bufferFrom;
    alloc: typeof alloc;
    allocUnsafe: typeof alloc;
    allocUnsafeSlow: typeof alloc;
    concat: typeof concat;
    isBuffer: typeof isBuffer;
    isEncoding: typeof isEncoding;
    byteLength: typeof byteLength;
    compare(a: Uint8Array, b: Uint8Array): number;
  };
}
