import {afterEach, describe, expect, it, vi} from "vitest";
import type {AdapterContentOptions} from "./content-inputs.js";
import type {IndexedProjectContent} from "./indexed-project-content.js";
import {loadCoreModule} from "./core-module.js";
import {mountFileSaveCore, type FileSaveGame} from "./file-save-core.js";

vi.mock("./core-module.js", () => ({loadCoreModule: vi.fn()}));

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

async function mountFixture() {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const frameWindow = frame.contentWindow!;
  const doc = frameWindow.document;
  const target = doc.createElement("div");
  doc.body.append(target);

  const game: FileSaveGame<null> = {
    frames: () => 0,
    status: () => ({progress: false, revision: "0", changed: false}),
    acknowledge: vi.fn(),
    export: vi.fn(async () => ({snapshot: null, revision: "0"})),
    close: vi.fn(async () => undefined),
    pause: vi.fn(async () => undefined),
    resume: vi.fn(async () => undefined),
    volume: vi.fn(),
  };
  vi.mocked(loadCoreModule).mockResolvedValue({
    module: {abi: "test-v1", create: vi.fn(async () => game)},
    assets: {},
    close: vi.fn(),
  });
  const project = {
    project: vi.fn(async () => []),
    read: vi.fn(),
    close: vi.fn(async () => undefined),
  } as unknown as IndexedProjectContent;

  const mounted = await mountFileSaveCore<null>({
    parameters: {projectIndexURL: "/index.json", contentDigest: "a".repeat(64), runtimeBaseURL: "/provider/"},
    target,
    frameWindow,
    restore: null,
    content: {assetIndex: {}, contentSession: {} as AdapterContentOptions["contentSession"]},
    reportExit: vi.fn(),
    identity: "test",
    project,
    abi: "test-v1",
    prefix: "TEST",
    displayName: "Test Core",
    assetDirectory: "assets/test/",
    assets: ["core.mjs"],
    entry: "core.mjs",
    registration: "testCore",
    assetArguments: {},
    coreOptions: {},
    gamepadProtocol: null,
    codec: {format: "test-v1", encode: () => new Uint8Array(), decode: () => null},
  });
  const canvas = mounted.getCanvas()!;
  const EventCtor = (frameWindow as Window & {Event?: typeof Event}).Event ?? Event;
  const dispatchPointerDown = () => canvas.dispatchEvent(new EventCtor("pointerdown"));
  return {mounted, canvas, target, doc, dispatchPointerDown};
}

describe("file-save-core pointer focus", () => {
  it("focuses the canvas on pointerdown when no sibling editable element is active", async () => {
    const {mounted, canvas, target, doc, dispatchPointerDown} = await mountFixture();
    try {
      const button = doc.createElement("button");
      target.append(button);
      button.focus();
      expect(doc.activeElement).toBe(button);

      dispatchPointerDown();
      expect(doc.activeElement).toBe(canvas);

      const externalInput = doc.createElement("input");
      doc.body.append(externalInput);
      externalInput.focus();
      expect(doc.activeElement).toBe(externalInput);

      dispatchPointerDown();
      expect(doc.activeElement).toBe(canvas);

      const nonEditable = doc.createElement("div");
      nonEditable.setAttribute("contenteditable", "false");
      nonEditable.tabIndex = 0;
      target.append(nonEditable);
      nonEditable.focus();
      expect(doc.activeElement).toBe(nonEditable);

      dispatchPointerDown();
      expect(doc.activeElement).toBe(canvas);
    } finally {
      await mounted.exit();
    }
  });

  it("skips stealing focus when a sibling editable element inside canvas.parentElement is focused", async () => {
    const {mounted, canvas, target, doc, dispatchPointerDown} = await mountFixture();
    try {
      const imeInput = doc.createElement("input");
      imeInput.type = "text";
      imeInput.tabIndex = -1;
      target.append(imeInput);
      const blur = vi.fn();
      imeInput.addEventListener("blur", blur);
      imeInput.focus();
      expect(doc.activeElement).toBe(imeInput);

      const canvasFocus = vi.spyOn(canvas, "focus");
      dispatchPointerDown();
      expect(canvasFocus).not.toHaveBeenCalled();
      expect(blur).not.toHaveBeenCalled();
      expect(doc.activeElement).toBe(imeInput);

      const textarea = doc.createElement("textarea");
      target.append(textarea);
      textarea.focus();
      dispatchPointerDown();
      expect(doc.activeElement).toBe(textarea);

      const editable = doc.createElement("div");
      editable.setAttribute("contenteditable", "true");
      editable.tabIndex = 0;
      target.append(editable);
      editable.focus();
      dispatchPointerDown();
      expect(doc.activeElement).toBe(editable);
      expect(canvasFocus).not.toHaveBeenCalled();
    } finally {
      await mounted.exit();
    }
  });

  it("forwards optional openAsyncGroup alongside openSyncGroup and syncClientURL to core.create", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const frameWindow = frame.contentWindow!;
    const target = frameWindow.document.createElement("div");
    frameWindow.document.body.append(target);
    const create = vi.fn(async () => ({
      frames: () => 0,
      status: () => ({progress: false, revision: "0", changed: false}),
      acknowledge: vi.fn(),
      export: vi.fn(async () => ({snapshot: null, revision: "0"})),
      close: vi.fn(async () => undefined),
      pause: vi.fn(async () => undefined),
      resume: vi.fn(async () => undefined),
      volume: vi.fn(),
    }));
    vi.mocked(loadCoreModule).mockResolvedValue({
      module: {abi: "test-v1", create},
      assets: {},
      close: vi.fn(),
    });
    const openSyncGroup = vi.fn();
    const openAsyncGroup = vi.fn();
    const syncClient = vi.fn(async () => "blob:sync-client");
    const project = {
      project: vi.fn(async () => []),
      read: vi.fn(),
      openSyncGroup,
      openAsyncGroup,
      syncClient,
      close: vi.fn(async () => undefined),
    } as unknown as IndexedProjectContent;
    const mounted = await mountFileSaveCore<null>({
      parameters: {projectIndexURL: "/index.json", contentDigest: "a".repeat(64), runtimeBaseURL: "/provider/"},
      target,
      frameWindow,
      restore: null,
      content: {
        assetIndex: {},
        contentSession: {inputPolicy: () => ({bridge: "SYNC_WORKER"})} as unknown as AdapterContentOptions["contentSession"],
      },
      reportExit: vi.fn(),
      identity: "test",
      project,
      abi: "test-v1",
      prefix: "TEST",
      displayName: "Test Core",
      assetDirectory: "assets/test/",
      assets: ["core.mjs"],
      entry: "core.mjs",
      registration: "testCore",
      assetArguments: {},
      coreOptions: {},
      gamepadProtocol: null,
      codec: {format: "test-v1", encode: () => new Uint8Array(), decode: () => null},
    });
    try {
      expect(create).toHaveBeenCalledWith(expect.objectContaining({
        openSyncGroup,
        openAsyncGroup,
        syncClientURL: "blob:sync-client",
      }));
    } finally {
      await mounted.exit();
    }
  });
});
