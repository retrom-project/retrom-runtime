import {createHash} from "node:crypto";
import {createReadStream, createWriteStream} from "node:fs";
import {mkdir, readFile, rename, rm, stat} from "node:fs/promises";
import {dirname, isAbsolute, join} from "node:path";
import {pipeline} from "node:stream/promises";
import {createGunzip} from "node:zlib";
import {
  VN_TRANSLATION_MAX_BYTES,
  compileRetromTextHook,
  parseVnTranslationObject,
  validateStandaloneTranslationPack,
} from "../dist/runtime/index.js";

function requireAbsolutePath(value, code) {
  if (typeof value !== "string" || !isAbsolute(value) || value.includes("\0")) {
    throw new Error(code);
  }
  return value;
}

export async function writeAtomicBytes(outputPath, bytes) {
  if (!(bytes instanceof Uint8Array) && Object.prototype.toString.call(bytes) !== "[object Uint8Array]") {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  const buffer = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buffer.byteLength > VN_TRANSLATION_MAX_BYTES) {
    throw new Error("RUNTIME_TRANSLATION_TOO_LARGE");
  }
  await mkdir(dirname(outputPath), {recursive: true});
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const temp = join(dirname(outputPath), `.tr-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  try {
    const stream = createWriteStream(temp, {flags: "wx", mode: 0o600});
    await new Promise((resolve, reject) => {
      stream.once("error", reject);
      stream.end(buffer, err => err ? reject(err) : resolve());
    });
    await rename(temp, outputPath);
  } catch (error) {
    await rm(temp, {force: true}).catch(() => {});
    throw error;
  }
  return {sizeBytes: buffer.byteLength, sha256};
}

export async function writeAtomicJson(outputPath, value) {
  return writeAtomicBytes(outputPath, Buffer.from(JSON.stringify(value), "utf8"));
}

export async function readBoundedUploadBytes(uploadPath, signal) {
  const info = await stat(uploadPath);
  if (!info.isFile() || info.size <= 0 || info.size > VN_TRANSLATION_MAX_BYTES) {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  const raw = await readFile(uploadPath, {signal});
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    const chunks = [];
    let total = 0;
    const gunzip = createGunzip();
    const source = createReadStream(uploadPath);
    try {
      await pipeline(source, gunzip, async function (stream) {
        for await (const chunk of stream) {
          signal?.throwIfAborted();
          total += chunk.length;
          if (total > VN_TRANSLATION_MAX_BYTES) {throw new Error("RUNTIME_TRANSLATION_TOO_LARGE");}
          chunks.push(chunk);
        }
      }, {signal});
    } catch (error) {
      if (error instanceof Error && error.message === "RUNTIME_TRANSLATION_TOO_LARGE") {throw error;}
      throw new Error("RUNTIME_TRANSLATION_INVALID");
    }
    if (total === 0) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
    return Buffer.concat(chunks, total);
  }
  return raw;
}

export async function readBoundedJson(filePath, signal) {
  const bytes = await readBoundedUploadBytes(filePath, signal);
  try {
    return JSON.parse(new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes));
  } catch {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
}

/**
 * Self-contained server-side validation for mounting a finished translation
 * JSON (canonical retrom-vn-translation-v1 or direct MTool flat-kv dictionary)
 * without unpacking or reading game files.
 */
export async function validateTranslationPack(input, signal) {
  signal?.throwIfAborted();
  if (!input || typeof input !== "object" || typeof input.engine !== "string" || !input.engine.length) {
    throw new Error("RUNTIME_TRANSLATION_INPUT_INVALID");
  }
  const uploadPath = requireAbsolutePath(input.uploadPath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const outputPath = requireAbsolutePath(input.outputPath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const runtimeOutputPath = input.runtimeOutputPath === undefined || input.runtimeOutputPath === null
    ? null
    : requireAbsolutePath(input.runtimeOutputPath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const parsed = await readBoundedJson(uploadPath, signal);
  const validated = validateStandaloneTranslationPack(parsed, input.engine);
  const written = await writeAtomicJson(outputPath, validated.document);
  let runtime = null;
  if (runtimeOutputPath && validated.document.engine !== "tyranoscript") {
    signal?.throwIfAborted();
    const hook = compileRetromTextHook(validated.document);
    if (hook) {
      signal?.throwIfAborted();
      const compiled = await writeAtomicBytes(runtimeOutputPath, hook.binary);
      runtime = {
        format: "rtxtthk1",
        sizeBytes: compiled.sizeBytes,
        sha256: compiled.sha256,
      };
    }
  }
  return {
    format: validated.document.format,
    engine: validated.document.engine,
    sizeBytes: written.sizeBytes,
    sha256: written.sha256,
    stats: validated.document.stats,
    report: validated.report,
    runtime,
  };
}

/**
 * Compile a stored canonical `retrom-vn-translation-v1` JSON file into a
 * precompiled `RTXTTHK1` binary table on disk.
 */
export async function compileTranslationHook(input, signal) {
  signal?.throwIfAborted();
  if (!input || typeof input !== "object") {
    throw new Error("RUNTIME_TRANSLATION_INPUT_INVALID");
  }
  const inputPath = requireAbsolutePath(input.inputPath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const outputPath = requireAbsolutePath(input.outputPath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const parsed = await readBoundedJson(inputPath, signal);
  signal?.throwIfAborted();
  const document = parseVnTranslationObject(parsed, "RUNTIME_TRANSLATION_INVALID");
  const hook = compileRetromTextHook(document);
  if (!hook) {
    return {format: null, sizeBytes: 0, sha256: ""};
  }
  signal?.throwIfAborted();
  const written = await writeAtomicBytes(outputPath, hook.binary);
  return {
    format: "rtxtthk1",
    sizeBytes: written.sizeBytes,
    sha256: written.sha256,
  };
}
