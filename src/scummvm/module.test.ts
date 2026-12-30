// @vitest-environment jsdom
import {afterEach, describe, expect, it, vi} from "vitest";
import {loadScummvmModule} from "./module.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {StartupActivity} from "../provider/startup-watchdog.js";
import {contentSessionFixture} from "../../tests/content-session-fixture.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(close => close()));
  vi.restoreAllMocks();
});

describe("loadScummvmModule", () => {
  it("materializes scummvm.mjs and rewrites relative imports before loading blob entry script", async () => {
    const entrySource = [
      'import createModule from "./scummvm.mjs";',
      'export const adapterAbi = "scummvm-host-v1";',
      "export function createScummVM(options) { return createModule(options); }",
      "globalThis.__RETROM_SCUMMVM_MODULE_V1__ = {adapterAbi, createScummVM};",
    ].join("\n");
    const runtimeSource = "export default async function createModule() { return {}; }";
    const entryBytes = new TextEncoder().encode(entrySource);
    const runtimeBytes = new TextEncoder().encode(runtimeSource);

    const owner = contentSessionFixture(location.origin, undefined, "scummvm");
    cleanups.push(owner.close);
    const openSpy = vi.spyOn(owner.session, "open").mockImplementation(async (source) => ({
      id: source.url,
      abi: "content-io-v1",
      sizeBytes: source.url.endsWith("scummvm-retrom.mjs") ? entryBytes.byteLength : runtimeBytes.byteLength,
      tryReadInto: () => null,
      readInto: async () => 0,
      stream: async function* () {},
      close: async () => {},
    }));
    vi.spyOn(owner.session, "materialize").mockImplementation(async (id, _req, _sig, report) => {
      const bytes = id.endsWith("scummvm-retrom.mjs") ? entryBytes : runtimeBytes;
      report?.({readyBytes: bytes.byteLength, totalBytes: bytes.byteLength, networkBytes: bytes.byteLength, attempt: 1, committed: false});
      return {
        kind: "BYTES",
        bytes,
        receipt: {
          objectKey: id,
          storageGeneration: "g",
          sizeBytes: bytes.byteLength,
          localSha256: "a".repeat(64),
          assurance: "EXPECTED_SHA256",
          pinnedEtag: null,
        },
      };
    });

    const createdBlobs: Array<{url: string; text: string}> = [];
    const revokedUrls: string[] = [];
    let counter = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
      const url = `blob:http://localhost/scummvm-${++counter}`;
      createdBlobs.push({url, text: ""});
      if (blob instanceof Blob) {
        void blob.text().then(text => {
          const item = createdBlobs.find(entry => entry.url === url);
          if (item) {item.text = text;}
        });
      }
      return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    const frame = document.createElement("iframe");
    document.body.append(frame);
    const frameWindow = frame.contentWindow!;
    const appendedSrcs: string[] = [];
    const origAppend = frameWindow.document.head.append.bind(frameWindow.document.head);
    vi.spyOn(frameWindow.document.head, "append").mockImplementation((...nodes) => {
      origAppend(...nodes);
      for (const node of nodes) {
        if (typeof node !== "string" && "tagName" in node && node.tagName === "SCRIPT") {
          const script = node as HTMLScriptElement;
          appendedSrcs.push(script.src);
          Object.assign(frameWindow, {
            __RETROM_SCUMMVM_MODULE_V1__: {adapterAbi: "scummvm-host-v1", createScummVM: vi.fn()},
          });
          queueMicrotask(() => script.dispatchEvent(new Event("load")));
        }
      }
    });

    const activity = new StartupActivity();
    const content: AdapterContentOptions = {
      assetIndex: {
        "assets/scummvm/scummvm-retrom.mjs": {sha256: "a".repeat(64), sizeBytes: entryBytes.byteLength},
        "assets/scummvm/scummvm.mjs": {sha256: "b".repeat(64), sizeBytes: runtimeBytes.byteLength},
      },
      contentSession: owner.session,
      startupActivity: activity,
    };

    try {
      const loaded = await loadScummvmModule(
        "http://localhost/runtime/assets/scummvm/scummvm-retrom.mjs",
        frameWindow,
        undefined,
        content,
      );
      expect(loaded).toMatchObject({adapterAbi: "scummvm-host-v1"});
      expect(openSpy.mock.calls.map(([s]) => s.url)).toEqual(expect.arrayContaining([
        "http://localhost/runtime/assets/scummvm/scummvm-retrom.mjs",
        "http://localhost/runtime/assets/scummvm/scummvm.mjs",
      ]));
      await new Promise(resolve => setTimeout(resolve, 0));
      const entryBlob = createdBlobs.find(item => item.url === appendedSrcs[0]);
      const runtimeBlob = createdBlobs.find(item => item.url !== appendedSrcs[0]);
      expect(runtimeBlob).toBeDefined();
      expect(entryBlob).toBeDefined();
      expect(entryBlob!.text).not.toContain('"./scummvm.mjs"');
      expect(entryBlob!.text).toContain(`"${runtimeBlob!.url}"`);
      expect(revokedUrls).toEqual(expect.arrayContaining([entryBlob!.url, runtimeBlob!.url]));
      expect(activity.snapshot.progress).toBeGreaterThan(0);
    } finally {
      frame.remove();
    }
  });

  it("rewrites relative imports to absolute runtime URLs when scummvm.mjs is not in assetIndex", async () => {
    const entrySource = 'import createModule from "./scummvm.mjs";\nglobalThis.__RETROM_SCUMMVM_MODULE_V1__ = {adapterAbi: "scummvm-host-v1", createScummVM: createModule};';
    const entryBytes = new TextEncoder().encode(entrySource);
    const owner = contentSessionFixture(location.origin, undefined, "scummvm");
    cleanups.push(owner.close);
    vi.spyOn(owner.session, "open").mockResolvedValue({
      id: "entry",
      abi: "content-io-v1",
      sizeBytes: entryBytes.byteLength,
      tryReadInto: () => null,
      readInto: async () => 0,
      stream: async function* () {},
      close: async () => {},
    });
    vi.spyOn(owner.session, "materialize").mockResolvedValue({
      kind: "BYTES",
      bytes: entryBytes,
      receipt: {
        objectKey: "entry",
        storageGeneration: "g",
        sizeBytes: entryBytes.byteLength,
        localSha256: "a".repeat(64),
        assurance: "EXPECTED_SHA256",
        pinnedEtag: null,
      },
    });

    let blobTextPromise: Promise<string> | null = null;
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
      if (blob instanceof Blob) {blobTextPromise = blob.text();}
      return "blob:http://localhost/scummvm-entry-only";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const frame = document.createElement("iframe");
    document.body.append(frame);
    const frameWindow = frame.contentWindow!;
    vi.spyOn(frameWindow.document.head, "append").mockImplementation((...nodes) => {
      for (const node of nodes) {
        if (typeof node !== "string" && "tagName" in node && node.tagName === "SCRIPT") {
          const script = node as HTMLScriptElement;
          Object.assign(frameWindow, {
            __RETROM_SCUMMVM_MODULE_V1__: {adapterAbi: "scummvm-host-v1", createScummVM: vi.fn()},
          });
          queueMicrotask(() => script.dispatchEvent(new Event("load")));
        }
      }
    });

    try {
      await loadScummvmModule(
        "http://localhost/runtime/assets/scummvm/scummvm-retrom.mjs",
        frameWindow,
        undefined,
        {
          assetIndex: {"assets/scummvm/scummvm-retrom.mjs": {sha256: "a".repeat(64), sizeBytes: entryBytes.byteLength}},
          contentSession: owner.session,
        },
      );
      expect(await blobTextPromise).toContain('"http://localhost/runtime/assets/scummvm/scummvm.mjs"');
      expect(await blobTextPromise).not.toContain('"./scummvm.mjs"');
    } finally {
      frame.remove();
    }
  });

  it("revokes runtimeBlobUrl if decoding entry script bytes throws", async () => {
    const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0xfd]);
    const runtimeBytes = new TextEncoder().encode("export default async function createModule() { return {}; }");
    const owner = contentSessionFixture(location.origin, undefined, "scummvm");
    cleanups.push(owner.close);
    vi.spyOn(owner.session, "open").mockImplementation(async (source) => ({
      id: source.url,
      abi: "content-io-v1",
      sizeBytes: source.url.endsWith("scummvm-retrom.mjs") ? invalidUtf8.byteLength : runtimeBytes.byteLength,
      tryReadInto: () => null,
      readInto: async () => 0,
      stream: async function* () {},
      close: async () => {},
    }));
    vi.spyOn(owner.session, "materialize").mockImplementation(async (id) => {
      const bytes = id.endsWith("scummvm-retrom.mjs") ? invalidUtf8 : runtimeBytes;
      return {
        kind: "BYTES",
        bytes,
        receipt: {
          objectKey: id,
          storageGeneration: "g",
          sizeBytes: bytes.byteLength,
          localSha256: "a".repeat(64),
          assurance: "EXPECTED_SHA256",
          pinnedEtag: null,
        },
      };
    });
    const created: string[] = [];
    const revoked: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      const u = `blob:http://localhost/leak-check-${created.length + 1}`;
      created.push(u);
      return u;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
      revoked.push(url);
    });

    await expect(loadScummvmModule(
      "http://localhost/runtime/assets/scummvm/scummvm-retrom.mjs",
      window,
      undefined,
      {
        assetIndex: {
          "assets/scummvm/scummvm-retrom.mjs": {sha256: "a".repeat(64), sizeBytes: invalidUtf8.byteLength},
          "assets/scummvm/scummvm.mjs": {sha256: "b".repeat(64), sizeBytes: runtimeBytes.byteLength},
        },
        contentSession: owner.session,
      },
    )).rejects.toThrow();
    expect(revoked).toEqual(created);
  });
});
