import {createHash} from "node:crypto";
import {createReadStream, createWriteStream} from "node:fs";
import {mkdir, readFile, rename, rm, stat} from "node:fs/promises";
import {dirname, isAbsolute, join} from "node:path";
import {pipeline} from "node:stream/promises";
import {createGunzip} from "node:zlib";
import {
  VN_TRANSLATION_MAX_BYTES,
  validateStandaloneTranslationPack,
} from "../dist/runtime/index.js";

function requireAbsolutePath(value, code) {
  if (typeof value !== "string" || !isAbsolute(value) || value.includes("\0")) {
    throw new Error(code);
  }
  return value;
}

export async function writeAtomicJson(outputPath, value) {
  await mkdir(dirname(outputPath), {recursive: true});
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");
  if (bytes.byteLength > VN_TRANSLATION_MAX_BYTES) {
    throw new Error("RUNTIME_TRANSLATION_TOO_LARGE");
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const temp = join(dirname(outputPath), `.tr-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  try {
    const stream = createWriteStream(temp, {flags: "wx", mode: 0o600});
    await new Promise((resolve, reject) => {
      stream.once("error", reject);
      stream.end(bytes, err => err ? reject(err) : resolve());
    });
    await rename(temp, outputPath);
  } catch (error) {
    await rm(temp, {force: true}).catch(() => {});
    throw error;
  }
  return {sizeBytes: bytes.byteLength, sha256};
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
  const parsed = await readBoundedJson(uploadPath, signal);
  const validated = validateStandaloneTranslationPack(parsed, input.engine);
  const written = await writeAtomicJson(outputPath, validated.document);
  return {
    format: validated.document.format,
    engine: validated.document.engine,
    sizeBytes: written.sizeBytes,
    sha256: written.sha256,
    stats: validated.document.stats,
    report: validated.report,
  };
}
