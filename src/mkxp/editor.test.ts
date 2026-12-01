import {afterEach, describe, expect, it, vi} from "vitest";
import {createMkxpGameEditor} from "./editor.js";
import {createHarness, mkxpConfig, mountMkxp} from "../../tests/mkxp-adapter-fixture.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createEditorFixture() {
  vi.useFakeTimers();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const allocations = new Map<number, string>();
  const freed: number[] = [];
  const submitted: Array<{type: string; body: Record<string, unknown>}> = [];
  let nextPtr = 10;
  let pollState = 0;
  let response = "";
  let acceptSubmit = 1;
  let resetCalls = 0;
  let exited = false;
  let reading = false;
  let healthyError: Error | null = null;
  let onSubmit: (request: {type: string; body: Record<string, unknown>}) => void = () => undefined;

  const module = {
    stringToNewUTF8: (text: string) => {
      const ptr = nextPtr++;
      allocations.set(ptr, text);
      return ptr;
    },
    _free: (ptr: number) => {
      freed.push(ptr);
      allocations.delete(ptr);
    },
    _runtime_editor_submit: (ptr: number) => {
      if (acceptSubmit !== 1) {return acceptSubmit;}
      const raw = allocations.get(ptr);
      if (!raw) {return 0;}
      const parsed = JSON.parse(raw) as {type: string; body: Record<string, unknown>};
      submitted.push(parsed);
      onSubmit(parsed);
      return 1;
    },
    _runtime_editor_poll: () => pollState,
    _runtime_editor_response_buffer: () => 4096,
    _runtime_editor_response_length: () => encoder.encode(response).byteLength,
    _runtime_editor_reset: () => {
      resetCalls += 1;
      pollState = 0;
      response = "";
    },
    UTF8ToString: (_ptr: number, length?: number) => {
      const bytes = encoder.encode(response);
      return decoder.decode(length === undefined ? bytes : bytes.subarray(0, length));
    },
  };

  const editor = createMkxpGameEditor(module, {
    assertHealthy: () => {if (healthyError) {throw healthyError;}},
    isExited: () => exited,
    isReading: () => reading,
  });

  return {
    editor,
    module,
    allocations,
    freed,
    submitted,
    setOnSubmit(fn: typeof onSubmit) {onSubmit = fn;},
    reply(payload: unknown, state = 1) {
      response = typeof payload === "string" ? payload : JSON.stringify(payload);
      pollState = state;
    },
    setAcceptSubmit(value: number) {acceptSubmit = value;},
    setExited(value: boolean) {exited = value;},
    setReading(value: boolean) {reading = value;},
    setHealthyError(error: Error | null) {healthyError = error;},
    get resetCalls() {return resetCalls;},
  };
}

describe("mkxp game editor", () => {
  it("requires the complete core editor ABI with no legacy fallback", () => {
    const base = createEditorFixture().module;
    const hooks = {assertHealthy: () => undefined, isExited: () => false, isReading: () => false};
    expect(() => createMkxpGameEditor(null, hooks)).toThrow("RPG_RUNTIME_ARTIFACT_INVALID");
    for (const key of Object.keys(base)) {
      const partial = {...base};
      Reflect.deleteProperty(partial, key);
      expect(() => createMkxpGameEditor(partial, hooks)).toThrow("RPG_RUNTIME_ARTIFACT_INVALID");
    }
  });

  it("handles categories, structured variables, self switches and frees request memory", async () => {
    const fixture = createEditorFixture();
    const event = {
      id: 2, label: "宝箱", x: 4, y: 5,
      switches: {A: true, B: false, C: false, D: false},
      pageUses: [{key: "A", page: 1, summary: "首句：发现宝物！"}],
    };
    fixture.setOnSubmit((request) => {
      if (request.type === "EDITOR_CATEGORIES") {
        fixture.reply({type: "EDITOR_CATEGORIES_RESULT", body: {categories: [
          {id: "gold", label: "金币"},
          {id: "actors", label: "角色", groups: [{id: "actors:1", label: "Alex"}]},
        ]}});
      } else if (request.type === "EDITOR_ENTRIES") {
        fixture.reply({type: "EDITOR_ENTRIES_RESULT", body: {entries: [
          {id: "1", label: "Stats", value: "数组 · 2 项", valueType: "collection", children: "variables:1"},
          {id: "1:1", label: "[0]", value: null, valueType: "null"},
          {id: "1:2", label: "[1]", value: 2.5, valueType: "number", min: -100, max: 100, step: "any"},
        ], nextOffset: null}});
      } else if (request.type === "EDITOR_SET") {
        fixture.reply({type: "EDITOR_SET_RESULT", body: {entry: {
          id: "1:2", label: "[1]", value: request.body.value, valueType: "number", min: -100, max: 100, step: "any",
        }}});
      } else if (request.type === "EDITOR_SELF_SWITCH_MAPS") {
        fixture.reply({type: "EDITOR_SELF_SWITCH_MAPS_RESULT", body: {
          currentMapId: 1, currentMapName: "村庄", maps: [{id: 1, label: "村庄"}], nextOffset: null,
        }});
      } else if (request.type === "EDITOR_SELF_SWITCH_EVENTS") {
        fixture.reply({type: "EDITOR_SELF_SWITCH_EVENTS_RESULT", body: {events: [event], nextOffset: null}});
      } else if (request.type === "EDITOR_SELF_SWITCH_SET") {
        fixture.reply({type: "EDITOR_SELF_SWITCH_SET_RESULT", body: {event}});
      }
    });

    await expect(fixture.editor.categories()).resolves.toEqual([
      {id: "gold", label: "金币"},
      {id: "actors", label: "角色", groups: [{id: "actors:1", label: "Alex"}]},
    ]);
    await expect(fixture.editor.entries("variables:1", "", 0, 40)).resolves.toMatchObject({nextOffset: null});
    await expect(fixture.editor.set("variables:1", "1:2", 7.25)).resolves.toMatchObject({value: 7.25});
    await expect(fixture.editor.selfSwitches!.maps("", 0, 40)).resolves.toMatchObject({currentMapId: 1});
    await expect(fixture.editor.selfSwitches!.events(1, "", 0, 40)).resolves.toMatchObject({events: [event]});
    await expect(fixture.editor.selfSwitches!.set(1, 2, "A", true)).resolves.toEqual(event);
    expect(fixture.allocations.size).toBe(0);
    expect(fixture.freed).toHaveLength(6);
    expect(fixture.resetCalls).toBe(6);
  });

  it("serializes concurrent calls and pauses idle timeout during remote content reads", async () => {
    const fixture = createEditorFixture();
    let active = 0;
    let maxConcurrent = 0;
    fixture.setOnSubmit(() => {
      active += 1;
      maxConcurrent = Math.max(maxConcurrent, active);
    });
    fixture.setReading(true);
    const first = fixture.editor.categories();
    const second = fixture.editor.categories();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fixture.submitted).toHaveLength(1);
    fixture.setReading(false);
    active -= 1;
    fixture.reply({type: "EDITOR_CATEGORIES_RESULT", body: {categories: [{id: "gold", label: "金币"}]}});
    await vi.advanceTimersByTimeAsync(16);
    await expect(first).resolves.toEqual([{id: "gold", label: "金币"}]);
    expect(fixture.submitted).toHaveLength(2);
    active -= 1;
    fixture.reply({type: "EDITOR_CATEGORIES_RESULT", body: {categories: [{id: "items", label: "道具"}]}});
    await vi.advanceTimersByTimeAsync(16);
    await expect(second).resolves.toEqual([{id: "items", label: "道具"}]);
    expect(maxConcurrent).toBe(1);
  });

  it("propagates structured core errors, frees rejected submits, and aborts on exit or timeout", async () => {
    const fixture = createEditorFixture();
    fixture.setOnSubmit(() => {
      fixture.reply({type: "ERROR", body: {code: "RPG_GAME_EDITOR_NOT_READY"}});
    });
    await expect(fixture.editor.entries("gold", "", 0, 40)).rejects.toThrow("RPG_GAME_EDITOR_NOT_READY");

    fixture.setAcceptSubmit(0);
    await expect(fixture.editor.categories()).rejects.toThrow("RPG_GAME_EDITOR_UNAVAILABLE");
    expect(fixture.allocations.size).toBe(0);

    fixture.setAcceptSubmit(1);
    fixture.setOnSubmit(() => undefined);
    const pendingExit = fixture.editor.categories().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(24);
    fixture.setExited(true);
    await vi.advanceTimersByTimeAsync(16);
    expect(await pendingExit).toEqual(new Error("RPG_GAME_EDITOR_UNAVAILABLE"));

    fixture.setExited(false);
    const pendingTimeout = fixture.editor.categories().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(15_050);
    expect(await pendingTimeout).toEqual(new Error("RPG_GAME_EDITOR_UNAVAILABLE"));
  });

  it.each([1, 2, 3] as const)("mounts mkxp RGSS %i with a live gameEditor and rejects cores missing editor exports", async (rgssVersion) => {
    const harness = createHarness();
    const mounted = await mountMkxp({...mkxpConfig(), rgssVersion}, harness.target, null, harness.dependencies);
    expect(mounted.gameEditor).toBeDefined();
    harness.runtime.setEditorHandler(() => ({
      response: {type: "EDITOR_CATEGORIES_RESULT", body: {categories: [{id: "gold", label: "金币"}]}},
    }));
    await expect(mounted.gameEditor!.categories()).resolves.toEqual([{id: "gold", label: "金币"}]);
    await mounted.exit();
    harness.frame.remove();

    const stale = createHarness();
    const original = stale.runtime.getEmscriptenModule();
    Reflect.deleteProperty(original, "_runtime_editor_submit");
    stale.runtime.getEmscriptenModule = () => original;
    await expect(mountMkxp({...mkxpConfig(), rgssVersion}, stale.target, null, stale.dependencies))
      .rejects.toThrow("RPG_RUNTIME_ARTIFACT_INVALID");
    stale.frame.remove();
  });

  it("accepts large 256 KiB category responses, rejects oversized payloads, and resets mailbox on read failure", async () => {
    const fixture = createEditorFixture();
    const longLabel = "勇".repeat(160);
    const groups = (prefix: string) => Array.from({length: 64}, (_, index) => ({
      id: `${prefix}:${index + 1}`,
      label: longLabel,
    }));
    fixture.setOnSubmit(() => {
      fixture.reply({type: "EDITOR_CATEGORIES_RESULT", body: {categories: [
        {id: "actors", label: "角色", groups: groups("actors")},
        {id: "skills", label: "技能", groups: groups("skills")},
        {id: "states", label: "状态", groups: groups("states")},
        {id: "classes", label: "职业", groups: groups("classes")},
      ]}});
    });
    const categories = await fixture.editor.categories();
    expect(categories).toHaveLength(4);
    expect(categories[0]?.groups).toHaveLength(64);
    expect(fixture.resetCalls).toBe(1);

    fixture.setOnSubmit(() => {
      fixture.reply("x".repeat(262_145), 1);
    });
    await expect(fixture.editor.categories()).rejects.toThrow("RPG_GAME_EDITOR_UNAVAILABLE");
    expect(fixture.resetCalls).toBe(2);

    const originalDecode = fixture.module.UTF8ToString;
    fixture.module.UTF8ToString = () => {throw new Error("boom");};
    fixture.setOnSubmit(() => {
      fixture.reply({type: "EDITOR_CATEGORIES_RESULT", body: {categories: []}});
    });
    await expect(fixture.editor.categories()).rejects.toThrow("boom");
    expect(fixture.resetCalls).toBe(3);
    fixture.module.UTF8ToString = originalDecode;
  });
});
