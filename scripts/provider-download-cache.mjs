import {createHash, randomUUID} from "node:crypto";
import {constants} from "node:fs";
import {lstat, mkdir, open, rename, rm, rmdir, writeFile} from "node:fs/promises";
import {isAbsolute, join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";

/** Reuse authenticated CAS archives; shared roots are read-only and only the local cache is published. */
export function createCachedProviderDownload({cacheRoot, readOnlyRoots = [], pins, download, onEvent}) {
  if (!isAbsolute(cacheRoot) || readOnlyRoots.some(root => !isAbsolute(root) || root === cacheRoot) ||
    !(pins instanceof Map) || typeof download !== "function") {throw new Error("PROVIDER_DOWNLOAD_CACHE_CONFIG");}
  return async (url, maximum) => {
    const pin = pins.get(url);
    if (!pin) {onEvent?.({kind: "download", url}); return download(url, maximum);}
    if (!/^[a-f0-9]{64}$/u.test(pin.sha256) || !Number.isSafeInteger(pin.sizeBytes) || pin.sizeBytes < 1 ||
      !Number.isSafeInteger(maximum) || pin.sizeBytes > maximum) {throw new Error("PROVIDER_DOWNLOAD_PIN_INVALID");}
    const find = async () => {
      for (const root of [cacheRoot, ...readOnlyRoots]) {
        const bytes = await readArchive(root, pin);
        if (bytes) {onEvent?.({kind: "hit", url, sha256: pin.sha256, root}); return bytes;}
      }
      return null;
    };
    const existing = await find();
    if (existing) {return existing;}
    const directory = join(cacheRoot, pin.sha256);
    await ensureDirectory(cacheRoot); await ensureDirectory(directory);
    const lock = join(directory, ".download-lock"), deadline = Date.now() + 300_000;
    for (;;) {
      try {await mkdir(lock); break;}
      catch (error) {
        if (error?.code !== "EEXIST") {throw error;}
        const completed = await find();
        if (completed) {return completed;}
        if (Date.now() >= deadline) {throw new Error("PROVIDER_DOWNLOAD_CACHE_LOCK_TIMEOUT");}
        await delay(50);
      }
    }
    const temporary = join(directory, `.archive-${process.pid}-${randomUUID()}`);
    try {
      const completed = await find();
      if (completed) {return completed;}
      onEvent?.({kind: "download", url, sha256: pin.sha256});
      const bytes = await download(url, maximum);
      if (!matches(bytes, pin)) {throw new Error("PROVIDER_DOWNLOAD_PIN_MISMATCH");}
      await writeFile(temporary, bytes, {flag: "wx"});
      await rename(temporary, join(directory, "archive"));
      return bytes;
    } finally {
      await rm(temporary, {force: true});
      await rmdir(lock);
    }
  };
}

async function readArchive(root, pin) {
  let file;
  try {
    for (const path of [root, join(root, pin.sha256)]) {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) {return null;}
    }
    file = await open(join(root, pin.sha256, "archive"), constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await file.stat();
    if (!before.isFile() || before.size !== pin.sizeBytes) {return null;}
    const bytes = await file.readFile(), after = await file.stat();
    return before.size === after.size && before.mtimeMs === after.mtimeMs && matches(bytes, pin) ? bytes : null;
  } catch (error) {
    if (["ENOENT", "ELOOP", "ENOTDIR"].includes(error?.code)) {return null;}
    throw error;
  } finally {await file?.close();}
}
async function ensureDirectory(path) {
  await mkdir(path, {recursive: true});
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) {throw new Error("PROVIDER_DOWNLOAD_CACHE_UNSAFE");}
}
function matches(bytes, pin) {
  return bytes instanceof Uint8Array && bytes.length === pin.sizeBytes &&
    createHash("sha256").update(bytes).digest("hex") === pin.sha256;
}
