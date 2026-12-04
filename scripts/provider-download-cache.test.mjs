import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {link, mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {test} from "node:test";
import {createCachedProviderDownload} from "./provider-download-cache.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const pin = bytes => ({sizeBytes: bytes.length, sha256: sha256(bytes)});

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), "provider-download-"));
  const routes = new Map(), requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    const body = routes.get(request.url);
    response.writeHead(body ? 200 : 404); response.end(body ?? "missing");
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const cacheRoot = join(root, "local"), shared = join(root, "shared"), pins = new Map();
  const download = async (url, maximum) => {
    const response = await fetch(url), bytes = Buffer.from(await response.arrayBuffer());
    if (!response.ok || !bytes.length || bytes.length > maximum) {throw new Error("NETWORK_SIZE_INVALID");}
    return bytes;
  };
  const make = () => createCachedProviderDownload({cacheRoot, readOnlyRoots: [shared], pins, download});
  const publish = async (directory, expected, bytes) => {
    const file = join(directory, expected.sha256, "archive");
    await mkdir(join(directory, expected.sha256), {recursive: true}); await writeFile(file, bytes);
    return file;
  };
  try {await run({root, cacheRoot, shared, pins, routes, requests, origin, make, publish});}
  finally {server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(root, {recursive: true, force: true});}
}

test("authenticated read-only CAS hits perform zero actual HTTP requests", async () => fixture(async f => {
  const bytes = Buffer.from("original pinned archive"), expected = pin(bytes), url = `${f.origin}/core-r1`;
  f.routes.set("/core-r1", bytes); f.pins.set(url, expected);
  const file = await f.publish(f.shared, expected, bytes), download = f.make();
  assert.deepEqual(await download(url, 1024), bytes);
  assert.equal(f.requests.length, 0);
  assert.deepEqual(await readFile(file), bytes);
  await assert.rejects(readFile(join(f.cacheRoot, expected.sha256, "archive")), {code: "ENOENT"});
}));

test("a normal miss is verified and reused from the local content cache", async () => fixture(async f => {
  const bytes = Buffer.from("downloaded bytes"), expected = pin(bytes), url = `${f.origin}/core-r1`;
  f.routes.set("/core-r1", bytes); f.pins.set(url, expected);
  const download = f.make();
  assert.deepEqual(await download(url, 1024), bytes);
  assert.deepEqual(await download(url, 1024), bytes);
  assert.deepEqual(f.requests, ["/core-r1"]);
  assert.deepEqual(await readFile(join(f.cacheRoot, expected.sha256, "archive")), bytes);
}));

test("corrupt read-only bytes are rejected without changing the shared CAS", async () => fixture(async f => {
  const bytes = Buffer.from("valid bytes"), bad = Buffer.from("wrong bytes"), expected = pin(bytes), url = `${f.origin}/core-r1`;
  f.routes.set("/core-r1", bytes); f.pins.set(url, expected);
  const file = await f.publish(f.shared, expected, bad);
  assert.deepEqual(await f.make()(url, 1024), bytes);
  assert.deepEqual(f.requests, ["/core-r1"]);
  assert.deepEqual(await readFile(file), bad);
}));

test("repairing a corrupt local hard link replaces the entry without writing its source", async () => fixture(async f => {
  const bytes = Buffer.from("valid bytes"), bad = Buffer.from("wrong bytes"), expected = pin(bytes), url = `${f.origin}/core-r1`;
  f.routes.set("/core-r1", bytes); f.pins.set(url, expected);
  const source = await f.publish(f.shared, expected, bad);
  await mkdir(join(f.cacheRoot, expected.sha256), {recursive: true});
  const local = join(f.cacheRoot, expected.sha256, "archive"); await link(source, local);
  assert.deepEqual(await f.make()(url, 1024), bytes);
  assert.deepEqual(await readFile(source), bad);
  assert.deepEqual(await readFile(local), bytes);
}));

test("an update keeps old cached cores and downloads only the new asset", async () => fixture(async f => {
  const old = Buffer.from("old immutable core"), next = Buffer.from("new immutable core");
  const oldUrl = `${f.origin}/r1`, nextUrl = `${f.origin}/r2`;
  f.pins.set(oldUrl, pin(old)); f.pins.set(nextUrl, pin(next));
  f.routes.set("/r1", old); f.routes.set("/r2", next); await f.publish(f.shared, pin(old), old);
  const download = f.make();
  assert.deepEqual(await download(oldUrl, 1024), old);
  assert.deepEqual(await download(nextUrl, 1024), next);
  assert.deepEqual(await download(oldUrl, 1024), old);
  assert.deepEqual(await download(nextUrl, 1024), next);
  assert.deepEqual(f.requests, ["/r2"]);
}));

test("downloaded bad bytes never become an authenticated cache entry", async () => fixture(async f => {
  const expected = pin(Buffer.from("expected")), url = `${f.origin}/core-r1`;
  f.pins.set(url, expected); f.routes.set("/core-r1", Buffer.from("tampered"));
  await assert.rejects(f.make()(url, 1024), /PROVIDER_DOWNLOAD_PIN_MISMATCH/u);
  await assert.rejects(readFile(join(f.cacheRoot, expected.sha256, "archive")), {code: "ENOENT"});
}));

test("concurrent builders share one verified download and atomic cache publication", async () => fixture(async f => {
  const bytes = Buffer.from("one transfer"), expected = pin(bytes), url = `${f.origin}/core-r1`;
  f.pins.set(url, expected); f.routes.set("/core-r1", bytes);
  const results = await Promise.all([f.make()(url, 1024), f.make()(url, 1024)]);
  assert.ok(results.every(value => value.equals(bytes)));
  assert.deepEqual(f.requests, ["/core-r1"]);
}));
