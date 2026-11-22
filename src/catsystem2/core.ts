import type {CatSystem2File} from "./content.js";
import type {ConvertedMovie} from "./media.js";

export type CatSystem2Pad = {connected: boolean; axes: readonly number[]; buttons: readonly Pick<GamepadButton, "pressed">[]};
type KeyboardSample = Pick<KeyboardEvent, "code" | "keyCode" | "isComposing" | "repeat">;
type InputBindings = {
  configuration: {keys: {enableJoypad: number}};
  gamepad(pads: readonly CatSystem2Pad[]): void;
  acceptsKeyboard(event: KeyboardSample): boolean;
  keyboard(event: KeyboardSample, down: boolean): void;
  wheel(up: boolean): void;
  releasePointer(): void;
  releaseAll(): void;
  resetPhysicalDevices(): void;
};
export type CatSystem2Engine = {
  readonly inputBindings: InputBindings;
  readonly storageNamespace: string | undefined;
  initialize(options?: {checkpoint: unknown}): Promise<void>;
  cancelHostModal(): void;
  dispose(): Promise<void>;
  step(count: number): Promise<void>;
  render(): Promise<void>;
  snapshot(): Promise<unknown>;
  hover(x: number | null, y: number | null): void;
  pointerButton(x: number, y: number, button: number, down: boolean): void;
};
type Game = {open(): Promise<void>};
export type CatSystem2SceneWorkers = {close(): void};
type EngineOptions = {game: Game; canvas: HTMLCanvasElement; video: HTMLVideoElement;
  audioContext: AudioContext; storageNamespace: string; prepareSceneWorkers?: boolean;
  sceneWorkers?: CatSystem2SceneWorkers; onClosed(): void};

export type CatSystem2Core = {
  CatSystem2: new (options: EngineOptions) => CatSystem2Engine;
  GameFiles: new (files: Map<string, CatSystem2File>, options: {identity: string; convertedMovie?: ConvertedMovie}) => Game;
  RangeFile: new (size: number, read: CatSystem2File["read"]) => CatSystem2File;
  prepareBrowserModules?(options: {signal?: AbortSignal; prepareSceneWorkers?: boolean}): Promise<CatSystem2SceneWorkers | undefined>;
  encodeCheckpointGraph(state: unknown, limit: number): Promise<Uint8Array>;
  decodeCheckpointGraph(bytes: Uint8Array, limit: number): unknown;
};

export async function loadCatSystem2(runtimeBaseURL: string): Promise<CatSystem2Core> {
  const base = new URL(runtimeBaseURL, location.href);
  const [engine, filesystem, checkpoint] = await Promise.all(["engine.mjs", "files.mjs", "checkpoint.mjs"].map(async path =>
    import(new URL(`src/${path}`, base).href) as Promise<Partial<CatSystem2Core>>));
  const {CatSystem2, prepareBrowserModules} = engine, {GameFiles, RangeFile} = filesystem;
  const {encodeCheckpointGraph, decodeCheckpointGraph} = checkpoint;
  if (typeof CatSystem2 !== "function" || typeof GameFiles !== "function" || typeof RangeFile !== "function" ||
    typeof encodeCheckpointGraph !== "function" || typeof decodeCheckpointGraph !== "function") {
    throw new Error("RUNTIME_CATSYSTEM2_ABI_MISMATCH");
  }
  return {CatSystem2, GameFiles, RangeFile, prepareBrowserModules: typeof prepareBrowserModules === "function" ? prepareBrowserModules : undefined,
    encodeCheckpointGraph, decodeCheckpointGraph};
}
