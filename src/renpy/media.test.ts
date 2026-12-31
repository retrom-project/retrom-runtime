import {describe, expect, it, vi} from "vitest";
import {hashBytes} from "../runtime/identity.js";
import {
  attachRenpyDerivedMediaBridge,
  detachRenpyDerivedMediaBridge,
  loadRenpyDerivedMedia,
  renpyDerivedMediaDir,
  renpyDerivedMediaKind,
  renpyDerivedMediaManifestPath,
  type RenpyDerivedMediaFile,
  type RenpyDerivedMediaHost,
} from "./media.js";

function makeFixture(clipCount = 2) {
  const released: string[] = [];
  const resolvers = new Map<string, () => void>();
  const files = new Map<string, RenpyDerivedMediaFile>();
  const records = [];

  for (let i = 1; i <= clipCount; i++) {
    const key = `video/clip_${i}.avi`;
    const output = `${renpyDerivedMediaDir}clip-000${i}-deadbeef000${i}.mp4`;
    const sha = String(i).repeat(64).slice(0, 64);
    const size = 1000 + i;
    records.push({
      key,
      sourceSize: 2000 + i,
      sourceSha256: "a".repeat(64),
      output,
      mime: "video/mp4",
      width: 640,
      height: 360,
      durationMs: 1200,
      hasAudio: true,
      sizeBytes: size,
      sha256: sha,
    });
    files.set(output, {
      size,
      sha256: sha,
      read: vi.fn(async () => new Uint8Array(size)),
      movieBlob: vi.fn(async () => {
        await new Promise<void>(resolve => {resolvers.set(key, resolve);});
        return {
          url: `blob:http://localhost/${key}`,
          release: () => {released.push(key);},
        };
      }),
    });
  }

  const manifestBytes = new TextEncoder().encode(JSON.stringify({
    kind: renpyDerivedMediaKind,
    schemaVersion: 1,
    sourceIdentity: "b".repeat(64),
    records,
  }));
  const manifestSha = hashBytes(manifestBytes);
  files.set(renpyDerivedMediaManifestPath, {
    size: manifestBytes.byteLength,
    sha256: manifestSha,
    read: vi.fn(async () => manifestBytes),
    movieBlob: vi.fn(),
  });
  return {files, released, resolvers, manifestBytes};
}

describe("Ren'Py derived media manifest validation and bounded LRU registry", () => {
  it("returns null immediately with zero reads when no derived media files exist", async () => {
    const registry = await loadRenpyDerivedMedia(new Map());
    expect(registry).toBeNull();
  });

  it("loads manifest lazily without materializing clips at boot, supports async request/poll, LRU eviction, and cleanup", async () => {
    const {files, released, resolvers} = makeFixture(5);
    const registry = await loadRenpyDerivedMedia(files);
    expect(registry).not.toBeNull();
    expect(registry!.keys()).toHaveLength(5);
    // Zero clips materialized at startup
    for (const [path, file] of files) {
      if (path !== renpyDerivedMediaManifestPath) {
        expect(file.movieBlob).not.toHaveBeenCalled();
      }
    }

    const host: RenpyDerivedMediaHost = {};
    attachRenpyDerivedMediaBridge(host, registry);
    expect(JSON.parse(host.__retromGetDerivedVideoKeys!()!)).toHaveLength(5);

    // Request clip 1 -> pending (0), deduplicates concurrent request, resolves to ready (1)
    const req1 = host.__retromRequestDerivedVideo!("VIDEO/CLIP_1.AVI");
    expect(req1).toBeGreaterThan(0);
    expect(host.__retromRequestDerivedVideo!("video/clip_1.avi")).toBe(req1);
    expect(host.__retromPollDerivedVideo!(req1)).toBe(0);
    expect(host.__retromGetDerivedVideoUrl!("video/clip_1.avi")).toBe("");

    resolvers.get("video/clip_1.avi")!();
    await vi.waitFor(() => expect(host.__retromPollDerivedVideo!(req1)).toBe(1));
    expect(host.__retromGetDerivedVideoUrl!("video/clip_1.avi")).toBe("url:blob:http://localhost/video/clip_1.avi");
    // Repeat request hits cache synchronously (returns 0)
    expect(host.__retromRequestDerivedVideo!("video/clip_1.avi")).toBe(0);

    // Fill cache beyond limit (4) -> oldest (clip_1) evicted and released
    for (let i = 2; i <= 5; i++) {
      const k = `video/clip_${i}.avi`;
      const id = registry!.request(k);
      resolvers.get(k)!();
      await vi.waitFor(() => expect(registry!.poll(id)).toBe(1));
    }
    expect(released).toEqual(["video/clip_1.avi"]);

    registry!.close();
    expect(released).toEqual([
      "video/clip_1.avi",
      "video/clip_2.avi",
      "video/clip_3.avi",
      "video/clip_4.avi",
      "video/clip_5.avi",
    ]);
    detachRenpyDerivedMediaBridge(host);
    expect(host.__retromGetDerivedVideoKeys).toBeUndefined();
  });

  it("fails closed on orphan files, hash mismatch, or invalid schema", async () => {
    const f1 = makeFixture(1);
    f1.files.set(`${renpyDerivedMediaDir}orphan.mp4`, {size: 4, sha256: "f".repeat(64), read: vi.fn(), movieBlob: vi.fn()});
    await expect(loadRenpyDerivedMedia(f1.files)).rejects.toThrow("RUNTIME_RENPY_MEDIA_INVALID");

    const f2 = makeFixture(1);
    const clip = f2.files.get(`${renpyDerivedMediaDir}clip-0001-deadbeef0001.mp4`)!;
    f2.files.set(`${renpyDerivedMediaDir}clip-0001-deadbeef0001.mp4`, {...clip, sha256: "0".repeat(64)});
    await expect(loadRenpyDerivedMedia(f2.files)).rejects.toThrow("RUNTIME_RENPY_MEDIA_INVALID");

    const f3 = makeFixture(1);
    f3.files.delete(renpyDerivedMediaManifestPath);
    await expect(loadRenpyDerivedMedia(f3.files)).rejects.toThrow("RUNTIME_RENPY_MEDIA_INVALID");
  });
});
