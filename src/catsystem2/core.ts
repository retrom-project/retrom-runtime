import type {CatSystem2File} from "./content.js";
import type {CatSystem2SaveFile} from "./game-save.js";
import type {ConvertedMovie} from "./media.js";
import type {CatSystem2TextEncoding} from "./options.js";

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
};
export type CatSystem2Engine = {
  readonly inputBindings: InputBindings;
  readonly storageNamespace: string | undefined;
  readonly importedGameSaveRevision: string | null;
  initialize(options: {gameSave: readonly CatSystem2SaveFile[] | null; signal: AbortSignal}): Promise<void>;
  gameSaveStatus(): {progress: boolean; revision: string; slotRevision?: string; busy?: boolean};
  exportGameSave(options?: {signal?: AbortSignal}): Promise<{files: readonly CatSystem2SaveFile[]; revision: string} | null>;
  cancelHostModal(): void;
  dispose(): Promise<void>;
  beginFrameWait(): object | null;
  frameWaitTime(frameWait: object): number | null;
  suspendFramePacing(): void;
  step(count: number, frameWait?: object | null, frameTimer?: number | null): Promise<void>;
  render(): Promise<void>;
  hover(x: number | null, y: number | null): void;
  pointerButton(x: number, y: number, button: number, down: boolean): void;
  diagnostics?(): unknown;
};
type Game = {open(): Promise<void>};
export type CatSystem2SceneWorkers = {close(): void};
type EngineOptions = {game: Game; canvas: HTMLCanvasElement; video: HTMLVideoElement;
  audioContext: AudioContext; storageNamespace: string; prepareSceneWorkers?: boolean;
  sceneWorkers?: CatSystem2SceneWorkers; frameSource: {now(): number};
  textEncoding?: CatSystem2TextEncoding;
  textHook?: Uint8Array;
  reclaimStorage?: (request: {targetBytes: number}) => Promise<unknown>; onClosed(): void};

export type CatSystem2Core = {
  CatSystem2: new (options: EngineOptions) => CatSystem2Engine;
  GameFiles: new (files: Map<string, CatSystem2File>, options: {identity: string; convertedMovie?: ConvertedMovie;
    overlayRoots?: string[]; overlayFontPath?: string; textCodepagePath?: string; enginePath?: string}) => Game;
  RangeFile: new (size: number, read: CatSystem2File["read"]) => CatSystem2File;
  prepareBrowserModules?(options: {signal?: AbortSignal; prepareSceneWorkers?: boolean}): Promise<CatSystem2SceneWorkers | undefined>;
};

export async function loadCatSystem2(runtimeBaseURL: string): Promise<CatSystem2Core> {
  const base = new URL(runtimeBaseURL, location.href);
  const [engine, filesystem] = await Promise.all(["engine.mjs", "files.mjs"].map(async path =>
    import(new URL(`src/${path}`, base).href) as Promise<Partial<CatSystem2Core>>));
  const {CatSystem2, prepareBrowserModules} = engine, {GameFiles, RangeFile} = filesystem;
  if (typeof CatSystem2 !== "function" || typeof GameFiles !== "function" || typeof RangeFile !== "function") {
    throw new Error("RUNTIME_CATSYSTEM2_ABI_MISMATCH");
  }
  return {CatSystem2, GameFiles, RangeFile, prepareBrowserModules: typeof prepareBrowserModules === "function" ? prepareBrowserModules : undefined};
}
