import {afterEach, expect, it, vi} from "vitest";
import {IndexedProjectContent as MajiroContent} from "../provider/indexed-project-content.js";
import {majiroTarget} from "../providers/retrom-runtime/majiro-declaration.js";
import {archiveFetchPolicy} from "../provider/content-policies.js";
import {abi} from "../content-io/identity.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

it("declares SYNC_WORKER range policy with 256 KiB archiveFetchPolicy and mounts cold ARC archives without downloading", async () => {
  expect(majiroTarget.contentIO.game).toMatchObject({mode: "RANGE", bridge: "SYNC_WORKER", result: "READER"});
  expect(majiroTarget.fetchPolicy).toEqual(archiveFetchPolicy);
  expect(majiroTarget.fetchPolicy?.networkWindowBytes).toBe(256 * 1024);
  expect(majiroTarget.fetchPolicy?.smallFileThresholdBytes).toBe(256 * 1024);

  const rows = [
    "game.exe",
    "scenario.arc",
    "data.arc",
    "fastdata.arc",
    "stream.arc",
    "voice.arc",
  ].map((path, index) => ({
    path,
    sizeBytes: (index + 1) * 512 * 1024 * 1024,
    sha256: "a".repeat(64),
    url: `http://localhost/game/${path}`,
    mediaType: "application/octet-stream",
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: rows}))));
  let current = 0;
  const session: AdapterContentSession = {
    preloaded: false,
    inputPolicy: () => majiroTarget.contentIO.game as ReturnType<AdapterContentSession["inputPolicy"]>,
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
  const content = new MajiroContent({assetIndex: {}, contentSession: session}, "MAJIRO_PROJECT_INDEX_INVALID");
  try {
    const files = await content.project("http://localhost/game/index.json", "b".repeat(64));
    expect(files.map(file => file.path)).toEqual(rows.map(file => file.path));
    expect(session.open).not.toHaveBeenCalled();
    expect(session.materialize).not.toHaveBeenCalled();
  } finally {await content.close();}
});
