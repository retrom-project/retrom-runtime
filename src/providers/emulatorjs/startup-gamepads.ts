import {installGamepadDirections} from "./gamepad-directions.js";

export type EmulatorGamepadInstance = {
  gamepad?: {
    getGamepads?: () => readonly (Gamepad | null)[];
    gamepads: readonly {id: string; index: number}[];
    listeners?: Record<string, ((event: {gamepadIndex: number; [key: string]: unknown}) => void) | undefined>;
  };
  gamepadSelection?: string[];
  gameManager?: {simulateInput?: (player: number, control: number, value: number) => void};
  updateGamepadLabels?: () => void;
};

export function initializeEmulatorJsGamepads(
  instance: EmulatorGamepadInstance,
  core = "",
  isRouted: () => boolean = () => false,
): () => void {
  const cleanupDirections = installGamepadDirections(instance.gamepad, core);
  const selection = instance.gamepadSelection;
  if (!selection || !instance.gamepad) {return cleanupDirections;}
  const gamepad = instance.gamepad;
  const listeners = gamepad.listeners;
  const restore: (() => void)[] = [cleanupDirections];
  let playerOneClaimed = false;
  const syncRoutedSelection = () => {
    let changed = false;
    for (let port = 0; port < selection.length; port += 1) {
      const matched = gamepad.gamepads.find((pad) => pad?.index === port);
      const nextId = matched ? `${matched.id}_${matched.index}` : "";
      if (selection[port] !== nextId) {
        selection[port] = nextId;
        changed = true;
      }
    }
    if (changed) {instance.updateGamepadLabels?.();}
  };
  // EmulatorJS stores connected pads densely but treats the browser's Gamepad.index
  // as an array position in these callbacks. A sole pad at index 1 otherwise
  // throws on its first button press and stops the polling loop.
  for (const eventName of ["connected", "buttondown", "buttonup", "axischanged"] as const) {
    const original = listeners?.[eventName];
    if (!original || !listeners) {continue;}
    const wrapped: typeof original = event => {
      const position = gamepad.gamepads.findIndex(pad => pad?.index === event.gamepadIndex);
      if (position < 0) {return;}
      if (isRouted()) {
        syncRoutedSelection();
      } else if (eventName === "buttondown" && !playerOneClaimed) {
        const pad = gamepad.gamepads[position];
        const id = `${pad.id}_${pad.index}`;
        const assigned = selection.indexOf(id);
        if (assigned > 0) {
          // A passive or drifting controller can enumerate first. The first
          // deliberate button press chooses P1; retain the displaced P1 as P2.
          const previous = selection[0];
          selection[0] = id;
          selection[assigned] = previous;
          for (let control = 0; control < 30; control += 1) {
            instance.gameManager?.simulateInput?.(0, control, 0);
          }
          instance.updateGamepadLabels?.();
        }
        if (assigned >= 0) {playerOneClaimed = true;}
      }
      original({...event, gamepadIndex: position});
    };
    listeners[eventName] = wrapped;
    restore.push(() => {if (listeners[eventName] === wrapped) {listeners[eventName] = original;}});
  }
  // GamepadHandler polls synchronously in its constructor, before EmulatorJS
  // subscribes to "connected". Reconcile that initial snapshot once, after the
  // control menu exists; later connections remain owned by EmulatorJS.
  if (isRouted()) {
    syncRoutedSelection();
  } else {
    let changed = false;
    for (const pad of gamepad.gamepads) {
      const id = `${pad.id}_${pad.index}`;
      if (selection.includes(id)) {continue;}
      const player = selection.indexOf("");
      if (player < 0) {break;}
      selection[player] = id;
      changed = true;
    }
    if (changed) {instance.updateGamepadLabels?.();}
  }
  return () => {for (const cleanup of restore) {cleanup();}};
}
