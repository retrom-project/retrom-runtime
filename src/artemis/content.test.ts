import {afterEach, expect, it, vi} from "vitest";
import {IndexedProjectContent as ArtemisContent} from "../provider/indexed-project-content.js";
import {contentObjectKey, MAX_READ_BYTES} from "../content-io/source.js";
import {ContentIOError} from "../content-io/errors.js";
import {abi} from "../content-io/identity.js";
import {artemisTarget} from "../providers/retrom-runtime/artemis-declaration.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";
import type {ContentReaderV1, ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

function fixture(count = 3, blocked?: "OPEN" | "READ") {
  const rows = Array.from({length: count}, (_, i) => ({
    path: i === 0 ? "root.pfs" : `root.pfs.${String(i - 1).padStart(3, "0")}`,
    url: `http://localhost/run/first/${i}`,
    sizeBytes: 16,
    sha256: "a".repeat(64),
    mediaType: "application/octet-stream",
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: rows}))));
  const sources: ContentSourceV1[] = [], readers: ContentReaderV1[] = [];
  const suspend = (signal?: AbortSignal) => new Promise<never>((_resolve, reject) => {
    signal!.addEventListener("abort", () => reject(new ContentIOError("ABORTED")), {once: true});
  });
  const session: AdapterContentSession = {
    preloaded: false,
    inputPolicy: () => artemisTarget.contentIO.game as ReturnType<AdapterContentSession["inputPolicy"]>,
    open: vi.fn(async (source, _policy, signal) => {
      sources.push(source);
      if (blocked === "OPEN") {await suspend(signal);}
      const reader: ContentReaderV1 = {
        id: String(readers.length),
        sizeBytes: source.sizeBytes,
        abi,
        readInto: vi.fn(async (offset, destination, signal) => {
          if (blocked === "READ") {await suspend(signal);}
          for (let i = 0; i < destination.length; i++) {destination[i] = (offset + i) & 0xff;}
          return destination.length;
        }),
        tryReadInto: vi.fn(() => null),
        close: vi.fn(async () => {}),
        stream: vi.fn(async function* () {yield new Uint8Array();}),
      };
      readers.push(reader);
      return reader;
    }),
    closeFile: vi.fn(async () => {}),
    materialize: vi.fn(),
  };
  const content = new ArtemisContent({assetIndex: {}, contentSession: session}, "ARTEMIS_PROJECT_INDEX_INVALID");
  return {content, session, rows, sources, readers};
}

it("reads only requested PFS ranges through Content I/O and preserves cache identity across Launch URLs", async () => {
  const f = fixture();
  await f.content.project("http://localhost/run/first/index", "a".repeat(64));
  expect(f.session.open).not.toHaveBeenCalled();
  expect(await f.content.read("root.pfs", 1, 3)).toEqual(new Uint8Array([1, 2, 3]));
  expect(await f.content.read("root.pfs", 0, 2)).toEqual(new Uint8Array([0, 1]));
  expect(f.session.open).toHaveBeenCalledOnce();
  expect(f.sources[0]).toMatchObject({
    identity: {kind: "INDEX_ENTRY", projectDigest: "a".repeat(64), logicalPath: "root.pfs"},
    transport: "RANGE_REQUIRED",
    etagPolicy: "PIN_STRONG",
  });
  expect(f.session.materialize).not.toHaveBeenCalled();
  const second = fixture();
  second.rows.forEach(row => {row.url = row.url.replace("/first/", "/second/");});
  await second.content.project("http://localhost/run/second/index", "a".repeat(64));
  await second.content.read("root.pfs", 1, 3);
  expect(contentObjectKey(second.sources[0]!, location.origin)).toBe(contentObjectKey(f.sources[0]!, location.origin));
  await f.content.close();
  await second.content.close();
});

it("rejects out-of-bounds ranges and keeps preloaded projects on the same reader path", async () => {
  const f = fixture(1);
  f.rows[0]!.sizeBytes = 3_000_000_000;
  Object.assign(f.session, {preloaded: true});
  await f.content.project("http://localhost/index", "a".repeat(64));
  expect(() => f.content.read("missing.pfs", 0, 1)).toThrow(ContentIOError);
  expect(() => f.content.read("root.pfs", -1, 1)).toThrow(ContentIOError);
  expect(() => f.content.read("root.pfs", 0, MAX_READ_BYTES + 1)).toThrow(ContentIOError);
  expect(await f.content.read("root.pfs", 2, 2)).toEqual(new Uint8Array([2, 3]));
  expect(f.session.materialize).not.toHaveBeenCalled();
  await f.content.close();
});
