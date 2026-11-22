import {expect, it, vi} from "vitest";
import {BLOCK_BYTES} from "../content-io/source.js";
import {hashBytes} from "../runtime/identity.js";
import {mountedMovieSource, preparedMovies, sidecarDirectory} from "./media.js";

const supports = () => "probably";
function fixture(sourceSha256?: string) {
  const original = new Uint8Array(BLOCK_BYTES + 1).fill(5), output = Uint8Array.of(7);
  const hash = hashBytes(original);
  const record = {sources: ["movie.int/start.mpg", "start.mpg"], sourceSize: original.length, sourceSha256: sourceSha256 ?? hash,
    output: "start.mp4", outputSha256: hashBytes(output), mime: "video/mp4"};
  const input = new TextEncoder().encode(JSON.stringify({sourceIdentity: "a".repeat(64), records: [record]}));
  const movieBlob = vi.fn(async () => ({blob: new Blob([output], {type: "video/mp4"}), release: vi.fn()}));
  const files = new Map([[`${sidecarDirectory}provenance.json`, {size: input.length, sha256: hashBytes(input),
    read: vi.fn(async () => input), movieBlob}], [`${sidecarDirectory}start.mp4`,
  {size: output.length, sha256: record.outputSha256, read: vi.fn(async () => output), movieBlob}]]);
  const read = vi.fn(async (at: number, count: number) => original.slice(at - 60, at - 60 + count));
  const hit = {file: {size: original.length + 60, read}, offset: 60, size: original.length};
  const setRecords = (...records: unknown[]) => {
    const input = new TextEncoder().encode(JSON.stringify({sourceIdentity: "a".repeat(64), records}));
    files.set(`${sidecarDirectory}provenance.json`, {size: input.length, sha256: hashBytes(input),
      read: vi.fn(async () => input), movieBlob});
  };
  const alternate = (sources: string[]) => {
    const bytes = Uint8Array.of(9);
    const output = {...record, sources, output: "alternate.mp4", outputSha256: hashBytes(bytes)};
    const movieBlob = vi.fn(async () => ({blob: new Blob([bytes], {type: "video/mp4"}), release: vi.fn()}));
    files.set(`${sidecarDirectory}${output.output}`, {size: bytes.length, sha256: output.outputSha256,
      read: vi.fn(async () => bytes), movieBlob});
    return output;
  };
  return {files, hit, read, original, hash, movieBlob, record, setRecords, alternate};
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

it("refuses sidecars with incorrect source hashes or a mismatched indexed output", async () => {
  const f = fixture("1".repeat(64));
  const movie = await preparedMovies(f.files);
  await expect(movie!("start.mpg", f.hit, null, supports)).rejects.toThrow("RUNTIME_CATSYSTEM2_MEDIA_INVALID");
  expect(f.movieBlob).not.toHaveBeenCalled();
  f.files.get(`${sidecarDirectory}start.mp4`)!.sha256 = "2".repeat(64);
  await expect(preparedMovies(f.files)).rejects.toThrow("RUNTIME_CATSYSTEM2_MEDIA_INVALID");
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
  expect(new Uint8Array(await unlabelledStream!.blob.arrayBuffer())).toEqual(Uint8Array.of(9));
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
