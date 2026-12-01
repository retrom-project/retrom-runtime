import type {RuntimeGameEditorV1} from "../provider/module-api.js";
import {createRpgGameEditor} from "../rpgmaker/game-editor.js";

const maxRequestBytes = 16_384;
const maxResponseBytes = 262_144;
const pollIntervalMs = 8;
const idleTimeoutMs = 15_000;
const editorErrorCode = /^RPG_GAME_EDITOR_[A-Z0-9_]+$/u;
const requiredExports = [
  "_runtime_editor_submit",
  "_runtime_editor_poll",
  "_runtime_editor_response_buffer",
  "_runtime_editor_response_length",
  "_runtime_editor_reset",
  "_free",
  "stringToNewUTF8",
  "UTF8ToString",
] as const;

export type NativeMkxpEditorModule = {
  _runtime_editor_submit(ptr: number): number;
  _runtime_editor_poll(): number;
  _runtime_editor_response_buffer(): number;
  _runtime_editor_response_length(): number;
  _runtime_editor_reset(): void;
  _free(ptr: number): void;
  stringToNewUTF8(text: string): number;
  UTF8ToString(ptr: number, maxBytesToRead?: number): string;
};

export type MkxpEditorHooks = {
  assertHealthy(): void;
  isExited(): boolean;
  isReading(): boolean;
};

export function createMkxpGameEditor(value: unknown, hooks: MkxpEditorHooks): RuntimeGameEditorV1 {
  const module = assertEditorModule(value);
  const encoder = new TextEncoder();
  let tail: Promise<unknown> = Promise.resolve();

  const runRequest = (type: string, body: Record<string, unknown>) => {
    const task = tail.then(() => dispatch(module, hooks, encoder, type, body),
      () => dispatch(module, hooks, encoder, type, body));
    tail = task.then(() => undefined, () => undefined);
    return task;
  };

  return createRpgGameEditor({request: runRequest});
}

function assertEditorModule(value: unknown): NativeMkxpEditorModule {
  if (!value || typeof value !== "object") {throw new Error("RPG_RUNTIME_ARTIFACT_INVALID");}
  const candidate = value as Record<string, unknown>;
  for (const name of requiredExports) {
    if (typeof candidate[name] !== "function") {throw new Error("RPG_RUNTIME_ARTIFACT_INVALID");}
  }
  return value as NativeMkxpEditorModule;
}

async function dispatch(
  module: NativeMkxpEditorModule,
  hooks: MkxpEditorHooks,
  encoder: TextEncoder,
  type: string,
  body: Record<string, unknown>,
): Promise<{type: string; body: Record<string, unknown>}> {
  assertLive(hooks);
  const json = JSON.stringify({type, body});
  if (encoder.encode(json).byteLength > maxRequestBytes) {
    throw new Error("RPG_GAME_EDITOR_INVALID");
  }
  const ptr = module.stringToNewUTF8(json);
  let submitted = 0;
  try {
    submitted = module._runtime_editor_submit(ptr);
  } finally {
    module._free(ptr);
  }
  if (submitted !== 1) {throw unavailable();}
  const result = await waitForReply(module, hooks);
  let raw = "";
  try {
    const length = module._runtime_editor_response_length();
    raw = readResponse(module, length);
  } finally {
    if (!hooks.isExited()) {module._runtime_editor_reset();}
  }
  return decodeReply(raw, result);
}

async function waitForReply(module: NativeMkxpEditorModule, hooks: MkxpEditorHooks) {
  let idle = 0;
  let last = performance.now();
  while (idle < idleTimeoutMs) {
    assertLive(hooks);
    const state = module._runtime_editor_poll();
    if (state === 1 || state === -1) {return state;}
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    const now = performance.now();
    if (!hooks.isReading()) {idle += now - last;}
    last = now;
  }
  throw unavailable();
}

function readResponse(module: NativeMkxpEditorModule, length: number) {
  if (!Number.isSafeInteger(length) || length <= 0 || length > maxResponseBytes) {
    return "";
  }
  const buffer = module._runtime_editor_response_buffer();
  return buffer ? module.UTF8ToString(buffer, length) : "";
}

function decodeReply(raw: string, pollState: number): {type: string; body: Record<string, unknown>} {
  let parsed: unknown;
  try {parsed = JSON.parse(raw);} catch {throw unavailable();}
  if (!record(parsed) || typeof parsed.type !== "string" || !record(parsed.body)) {
    throw unavailable();
  }
  if (parsed.type === "ERROR") {
    const code = typeof parsed.body.code === "string" && editorErrorCode.test(parsed.body.code)
      ? parsed.body.code
      : "RPG_GAME_EDITOR_UNAVAILABLE";
    throw new Error(code);
  }
  if (pollState !== 1) {throw unavailable();}
  return {type: parsed.type, body: parsed.body};
}

function assertLive(hooks: MkxpEditorHooks) {
  if (hooks.isExited()) {throw unavailable();}
  hooks.assertHealthy();
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function unavailable() {return new Error("RPG_GAME_EDITOR_UNAVAILABLE");}
