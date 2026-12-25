import {expect, it, vi} from "vitest";
import {BLOCK_BYTES} from "../content-io/source.js";
import {hashBytes} from "../runtime/identity.js";
import {
  catSystem2DerivedMediaDir,
  catSystem2DerivedMediaKind,
  catSystem2DerivedMediaManifestPath,
  mountedMovieSource,
  preparedMovies,
} from "./media.js";

const supports = () => "probably";
function fixture(sourceSha256?: string) {
  const original = new Uint8Array(BLOCK_BYTES + 1).fill(5), output = Uint8Array.of(7);
  const hash = hashBytes(original);
  const record = {
    sources: ["movie.int/start.mpg", "movie/start.mpg", "start.mpg"],
    sourceSize: original.length,
    sourceSha256: sourceSha256 ?? hash,
    output: `${catSystem2DerivedMediaDir}clip-0001-start.mp4`,
    mime: "video/mp4",
    width: 1280,
    height: 720,
    durationMs: 1200,
    hasAudio: true,
    sizeBytes: output.length,
    sha256: hashBytes(output),
  };
  const encodeManifest = (records: unknown[], overrides: Record<string, unknown> = {}) =>
    new TextEncoder().encode(JSON.stringify({
      kind: catSystem2DerivedMediaKind,
      schemaVersion: 1,
      sourceIdentity: "a".repeat(64),
      records,
      ...overrides,
    }));
  const input = encodeManifest([record]);
  const movieBlob = vi.fn(async () => ({blob: new Blob([output], {type: "video/mp4"}), release: vi.fn()}));
  const files = new Map([
    [catSystem2DerivedMediaManifestPath, {size: input.length, sha256: hashBytes(input), read: vi.fn(async () => input), movieBlob}],
    [record.output, {size: output.length, sha256: record.sha256, read: vi.fn(async () => output), movieBlob}],
  ]);
  const read = vi.fn(async (at: number, count: number) => original.slice(at - 60, at - 60 + count));
  const hit = {file: {size: original.length + 60, read}, offset: 60, size: original.length};
  const setManifest = (records: unknown[], overrides: Record<string, unknown> = {}) => {
    const encoded = encodeManifest(records, overrides);
    files.set(catSystem2DerivedMediaManifestPath, {size: encoded.length, sha256: hashBytes(encoded),
      read: vi.fn(async () => encoded), movieBlob});
  };
  const setRecords = (...records: unknown[]) => setManifest(records);
  const alternate = (sources: string[]) => {
    const bytes = Uint8Array.of(9);
    const altRecord = {
      ...record,
      sources,
      output: `${catSystem2DerivedMediaDir}clip-0002-alternate.mp4`,
      sizeBytes: bytes.length,
      sha256: hashBytes(bytes),
    };
    const altMovieBlob = vi.fn(async () => ({blob: new Blob([bytes], {type: "video/mp4"}), release: vi.fn()}));
    files.set(altRecord.output, {size: bytes.length, sha256: altRecord.sha256,
      read: vi.fn(async () => bytes), movieBlob: altMovieBlob});
    return altRecord;
  };
  return {files, hit, read, original, hash, movieBlob, record, setRecords, setManifest, alternate};
}

it("compares the actual original mounted range in bounded blocks, then retains that provenance across aliases", async () => {
  const f = fixture();
  const movie = await preparedMovies(f.files);
  expect(f.read).not.toHaveBeenCalled();
  expect(await movie!("not-a-movie.mpg", f.hit, null, supports)).toBeNull();
  const prepared = await movie!("start.mpg", f.hit, null, supports);
  expect(prepared?.blob.type).toBe("video/mp4");
  expect(f.read.mock.calls).toEqual([[60, BLOCK_BYTES, undefined], [60 + BLOCK_BYTES, 1, undefined]]);
  await movie!("movie.int/start.mpg", f.hit, null, supports);
  expect(f.read).toHaveBeenCalledTimes(2);
  await movie!("another-native-alias", null, {bytes: f.original, sha256: f.hash}, supports);
  expect(f.movieBlob).toHaveBeenCalledTimes(3);
});

it("refuses derived media with incorrect source hashes, bad manifest header, size drift, or orphan files", async () => {
  const f = fixture("1".repeat(64));
  const movie = await preparedMovies(f.files);
  await expect(movie!("start.mpg", f.hit, null, supports)).rejects.toThrow("RUNTIME_CATSYSTEM2_MEDIA_INVALID");
  expect(f.movieBlob).not.toHaveBeenCalled();

  f.setManifest([f.record], {kind: "WRONG_KIND"});
  await expect(preparedMovies(f.files)).rejects.toThrow("RUNTIME_CATSYSTEM2_MEDIA_INVALID");

  f.setManifest([f.record], {schemaVersion: 2});
  await expect(preparedMovies(f.files)).rejects.toThrow("RUNTIME_CATSYSTEM2_MEDIA_INVALID");

  f.setRecords(f.record);
  f.files.get(f.record.output)!.size = 999;
  await expect(preparedMovies(f.files)).rejects.toThrow("RUNTIME_CATSYSTEM2_MEDIA_INVALID");

  f.files.get(f.record.output)!.size = f.record.sizeBytes;
  f.files.get(f.record.output)!.sha256 = "2".repeat(64);
  await expect(preparedMovies(f.files)).rejects.toThrow("RUNTIME_CATSYSTEM2_MEDIA_INVALID");

  f.files.get(f.record.output)!.sha256 = f.record.sha256;
  f.files.set(`${catSystem2DerivedMediaDir}orphan.mp4`, {
    size: 1, sha256: hashBytes(Uint8Array.of(1)), read: vi.fn(async () => Uint8Array.of(1)), movieBlob: f.movieBlob,
  });
  await expect(preparedMovies(f.files)).rejects.toThrow("RUNTIME_CATSYSTEM2_MEDIA_INVALID");
});

it("ignores legacy _retrom/catsystem2-media/ paths without compatibility fallback", async () => {
  const bytes = Uint8Array.of(7);
  const movieBlob = vi.fn(async () => ({blob: new Blob([bytes], {type: "video/mp4"}), release: vi.fn()}));
  const legacyFiles = new Map([
    ["_retrom/catsystem2-media/provenance.json", {size: 2, sha256: hashBytes(Uint8Array.of(123, 125)), read: vi.fn(async () => Uint8Array.of(123, 125)), movieBlob}],
    ["_retrom/catsystem2-media/start.mp4", {size: 1, sha256: hashBytes(bytes), read: vi.fn(async () => bytes), movieBlob}],
  ]);
  expect(await preparedMovies(legacyFiles)).toBeUndefined();
});

it("keeps conversions for different mounted locations with identical source bytes", async () => {
  const f = fixture();
  const alternate = f.alternate(["another.int/start.mpg"]);
  f.setRecords(f.record, {...f.record, sources: ["start.mpg", "also/start.mpg"]}, alternate);
  const movie = (await preparedMovies(f.files))!;
  const original = await movie("start.mpg", f.hit, null, supports);
  const independentlyMounted = await movie("another.int/start.mpg", {...f.hit, file: {...f.hit.file}}, null, supports);
  const unlabelledStream = await movie("unknown.mpg", null, {bytes: f.original, sha256: f.hash}, supports);
  expect(new Uint8Array(await original!.blob.arrayBuffer())).toEqual(Uint8Array.of(7));
  expect(new Uint8Array(await independentlyMounted!.blob.arrayBuffer())).toEqual(Uint8Array.of(9));
  expect(new Uint8Array(await unlabelledStream!.blob.arrayBuffer())).toEqual(Uint8Array.of(7));
  expect(f.read).toHaveBeenCalledTimes(4);
});

it("rejects incompatible conversions for the same alias and actual input bytes", async () => {
  const f = fixture();
  f.setRecords(f.record, f.alternate(["start.mpg"]));
  await expect(preparedMovies(f.files)).rejects.toThrow("RUNTIME_CATSYSTEM2_MEDIA_INVALID");
});

it("uses the mounted source digest when one alias names different source ranges", async () => {
  const f = fixture(), alternativeBytes = new Uint8Array(f.original.length).fill(8);
  f.setRecords(f.record, {...f.alternate(["start.mpg"]), sourceSha256: hashBytes(alternativeBytes)});
  const movie = (await preparedMovies(f.files))!;
  const alternateHit = {file: {size: alternativeBytes.length,
    read: async (offset: number, count: number) => alternativeBytes.slice(offset, offset + count)},
  offset: 0, size: alternativeBytes.length};
  const prepared = await movie("start.mpg", alternateHit, null, supports);
  expect(new Uint8Array(await prepared!.blob.arrayBuffer())).toEqual(Uint8Array.of(9));
  expect(f.movieBlob).not.toHaveBeenCalled();
});

it("opens a verified Blob for a complete mounted media file without materializing an archive", async () => {
  const f = fixture();
  const file = f.hit.file;
  const mounted = {...file, movieBlob: f.movieBlob, sha256: f.hash};
  const movie = mountedMovieSource(new WeakMap([[file, mounted]]));
  expect(await movie("movie.webm", f.hit, null, supports)).toBeNull();
  expect(await movie("movie.mp4", {file, offset: 0, size: file.size}, null, () => "")).toBeNull();
  expect(await movie("movie.mp4", {file, offset: 0, size: file.size}, null, supports)).not.toBeNull();
  expect(f.movieBlob).toHaveBeenCalledExactlyOnceWith("video/mp4");
  expect(f.read).not.toHaveBeenCalled();
});
