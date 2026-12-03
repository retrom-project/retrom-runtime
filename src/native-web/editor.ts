import type {RuntimeGameEditorV1} from "../provider/module-api.js";
import {createRpgGameEditor} from "../rpgmaker/game-editor.js";
import type {NativeChannel} from "./adapter.js";

type EditorChannel = Pick<NativeChannel, "request">;

export function createNativeGameEditor(channel: EditorChannel): RuntimeGameEditorV1 {
  return createRpgGameEditor(channel);
}
