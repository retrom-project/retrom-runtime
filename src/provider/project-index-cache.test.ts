import {afterEach, describe, expect, it, vi} from "vitest";
import {fetchMetadataJson} from "./metadata.js";

function installMemoryCacheStorage() {
  const buckets = new Map<string, Map<string, Response>>();
  const storage = {
    open: vi.fn(async (name: string) => {
      let bucket = buckets.get(name);
      if (!bucket) {bucket = new Map(); buckets.set(name, bucket);}
      const current = bucket;
      return {
        match: vi.fn(async (key: RequestInfo | URL) => {
          const hit = current.get(typeof key === "string" ? key : key instanceof URL ? key.href : key.url);
          return hit ? hit.clone() : undefined;
        }),
        put: vi.fn(async (key: RequestInfo | URL, response: Response) => {
          const k = typeof key === "string" ? key : key instanceof URL ? key.href : key.url;
          current.delete(k);
          current.set(k, response.clone());
        }),
        delete: vi.fn(async (key: RequestInfo | URL) => {
          const k = typeof key === "string" ? key : key instanceof URL ? key.href : key.url;
          return current.delete(k);
        }),
        keys: vi.fn(async () => [...current.keys()].map(url => ({url}) as Request)),
      } as unknown as Cache;
    }),
  } as unknown as CacheStorage;
  vi.stubGlobal("caches", storage);
  return {buckets, storage};
}

function makeIndexResponse(runId: string, files: Array<{path: string; blobId: string; sha256: string; sizeBytes: number}>) {
  return new Response(JSON.stringify({
    schemaVersion: 1,
    files: files.map(f => ({
      path: f.path,
      url: `/api/v1/runs/${runId}/resources/${f.blobId}/${f.path.split("/").pop()}`,
      sha256: f.sha256,
      sizeBytes: f.sizeBytes,
      mediaType: "application/octet-stream",
    })),
  }), {headers: {"Content-Type": "application/json"}});
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("persistent content-addressed project index cache", () => {
  it("reuses cached index across runs with zero network requests and rebinds file URLs to the new runId", async () => {
    installMemoryCacheStorage();
    const indexId = "a".repeat(64);
    const files = [
      {path: "www/index.html", blobId: "0123456789abcdef0123456789abcdef", sha256: "1".repeat(64), sizeBytes: 120},
      {path: "www/data/System.json", blobId: "fedcba9876543210fedcba9876543210", sha256: "2".repeat(64), sizeBytes: 450},
    ];
    const fetchMock = vi.fn().mockResolvedValueOnce(makeIndexResponse("run-1", files));
    vi.stubGlobal("fetch", fetchMock);

    const first = await fetchMetadataJson(`https://retrom.example/api/v1/runs/run-1/resources/index/${indexId}`, 1024 * 1024);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first).toEqual({
      schemaVersion: 1,
      files: [
        {
          path: "www/index.html",
          url: "/api/v1/runs/run-1/resources/0123456789abcdef0123456789abcdef/index.html",
          sha256: "1".repeat(64),
          sizeBytes: 120,
          mediaType: "application/octet-stream",
        },
        {
          path: "www/data/System.json",
          url: "/api/v1/runs/run-1/resources/fedcba9876543210fedcba9876543210/System.json",
          sha256: "2".repeat(64),
          sizeBytes: 450,
          mediaType: "application/octet-stream",
        },
      ],
    });

    // Second run with the same immutable indexId must hit persistent cache and rebind URLs to run-2.
    const second = await fetchMetadataJson(`https://retrom.example/api/v1/runs/run-2/resources/index/${indexId}`, 1024 * 1024);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second).toEqual({
      schemaVersion: 1,
      files: [
        {
          path: "www/index.html",
          url: "/api/v1/runs/run-2/resources/0123456789abcdef0123456789abcdef/index.html",
          sha256: "1".repeat(64),
          sizeBytes: 120,
          mediaType: "application/octet-stream",
        },
        {
          path: "www/data/System.json",
          url: "/api/v1/runs/run-2/resources/fedcba9876543210fedcba9876543210/System.json",
          sha256: "2".repeat(64),
          sizeBytes: 450,
          mediaType: "application/octet-stream",
        },
      ],
    });
  });

  it("misses cache and downloads fresh index whenever game files are edited or deleted (new indexId)", async () => {
    installMemoryCacheStorage();
    const indexV1 = "a".repeat(64);
    const indexV2 = "b".repeat(64);
    const v1Files = [
      {path: "www/index.html", blobId: "11111111111111111111111111111111", sha256: "1".repeat(64), sizeBytes: 120},
      {path: "www/removed.png", blobId: "22222222222222222222222222222222", sha256: "2".repeat(64), sizeBytes: 500},
    ];
    const v2Files = [
      {path: "www/index.html", blobId: "33333333333333333333333333333333", sha256: "3".repeat(64), sizeBytes: 125},
    ];
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(makeIndexResponse("run-1", v1Files))
      .mockResolvedValueOnce(makeIndexResponse("run-2", v2Files));
    vi.stubGlobal("fetch", fetchMock);

    await fetchMetadataJson(`https://retrom.example/api/v1/runs/run-1/resources/index/${indexV1}`, 1024 * 1024);
    const updated = await fetchMetadataJson(`https://retrom.example/api/v1/runs/run-2/resources/index/${indexV2}`, 1024 * 1024) as {
      files: Array<{path: string; url: string}>;
    };
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(updated.files.map(f => f.path)).toEqual(["www/index.html"]);
    expect(updated.files[0]!.url).toBe("/api/v1/runs/run-2/resources/33333333333333333333333333333333/index.html");
  });

  it("bypasses cache for non-content-addressed legacy UUID index URLs and recovers from corrupt cache entries", async () => {
    const {buckets} = installMemoryCacheStorage();
    const legacyUrl = "https://retrom.example/api/v1/runs/run-1/resources/index/e615d626-31ae-49ed-942b-c00aefad1999";
    const files = [{path: "www/index.html", blobId: "11111111111111111111111111111111", sha256: "1".repeat(64), sizeBytes: 10}];
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(makeIndexResponse("run-1", files))
      .mockResolvedValueOnce(makeIndexResponse("run-1", files))
      .mockResolvedValueOnce(makeIndexResponse("run-2", files));
    vi.stubGlobal("fetch", fetchMock);

    await fetchMetadataJson(legacyUrl, 1024 * 1024);
    await fetchMetadataJson(legacyUrl, 1024 * 1024);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Seed corrupt entry under a 64-hex indexId and ensure it self-heals via network fetch.
    const indexId = "c".repeat(64);
    const bucket = new Map<string, Response>();
    bucket.set(`https://retrom.example/__retrom_project_index_v1__/${indexId}`, new Response("{broken-json"));
    buckets.set("retrom-project-index-v1", bucket);

    const recovered = await fetchMetadataJson(`https://retrom.example/api/v1/runs/run-2/resources/index/${indexId}`, 1024 * 1024) as {
      files: Array<{url: string}>;
    };
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(recovered.files[0]!.url).toBe("/api/v1/runs/run-2/resources/11111111111111111111111111111111/index.html");
  });

  it("evicts oldest cached indexes beyond the 32-entry bound", async () => {
    const {buckets} = installMemoryCacheStorage();
    const files = [{path: "www/index.html", blobId: "11111111111111111111111111111111", sha256: "1".repeat(64), sizeBytes: 10}];
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(makeIndexResponse("run-x", files)));
    vi.stubGlobal("fetch", fetchMock);

    for (let i = 0; i < 35; i++) {
      const id = i.toString(16).padStart(64, "0");
      await fetchMetadataJson(`https://retrom.example/api/v1/runs/run-x/resources/index/${id}`, 1024 * 1024);
    }
    const bucket = buckets.get("retrom-project-index-v1");
    expect(bucket?.size).toBe(32);
  });
});
