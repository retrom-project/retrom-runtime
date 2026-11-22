import {expect, it, vi} from "vitest";
import {BLOCK_BYTES} from "../content-io/source.js";
import {hashBytes} from "../runtime/identity.js";
import {preparedMovies, sidecarDirectory} from "./media.js";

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
  return {files, hit, read, original, hash, movieBlob};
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
