import {afterEach, expect, it, vi} from "vitest";
import {IndexedProjectContent as FvpContent} from "../provider/indexed-project-content.js";
import {fvpTarget} from "../providers/retrom-runtime/fvp-declaration.js";
import {abi} from "../content-io/identity.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

it("mounts a cold FVP project index without downloading large .bin packs or movies", async () => {
  const rows = ["game.hcb", "graph.bin", "bgm.bin", "voice.bin", "movie/01.mpg"]
    .map((path, index) => ({
      path,
      sizeBytes: (index + 1) * 1024,
      sha256: "a".repeat(64),
      url: `http://localhost/game/${path}`,
      mediaType: "application/octet-stream",
    }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: rows}))));
  let current = 0;
  const session: AdapterContentSession = {
    preloaded: false,
    inputPolicy: () => fvpTarget.contentIO.game as ReturnType<AdapterContentSession["inputPolicy"]>,
    open: vi.fn(async source => ({
      id: String(current++),
      sizeBytes: source.sizeBytes,
      abi,
      close: vi.fn(async () => {}),
      readInto: vi.fn(),
      tryReadInto: vi.fn(),
      stream: vi.fn(),
    })),
    closeFile: vi.fn(async () => {}),
    materialize: vi.fn(),
  };
  const content = new FvpContent({assetIndex: {}, contentSession: session});
  try {
    const files = await content.project("http://localhost/game/index.json", "b".repeat(64));
    expect(files.map(file => file.path)).toEqual(rows.map(file => file.path));
    expect(session.open).not.toHaveBeenCalled();
    expect(session.materialize).not.toHaveBeenCalled();
  } finally {await content.close();}
});
