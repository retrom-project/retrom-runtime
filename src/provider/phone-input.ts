/** Each named input source owns its held actions; releasing one source preserves others. */
export function createActionInputState<A extends string>(send: (action: A, pressed: boolean) => void) {
  const sources = new Map<string, Set<A>>();
  const held = new Set<A>();
  const sync = () => {
    const desired = new Set<A>();
    for (const actions of sources.values()) {
      for (const action of actions) {desired.add(action);}
    }
    for (const action of [...held]) {
      if (!desired.has(action)) {held.delete(action); send(action, false);}
    }
    for (const action of desired) {
      if (!held.has(action)) {held.add(action); send(action, true);}
    }
  };
  return {
    replace(source: string, actions: Iterable<A>) {
      const next = new Set(actions);
      if (next.size) {sources.set(source, next);} else {sources.delete(source);}
      sync();
    },
    set(source: string, action: A, pressed: boolean) {
      const next = new Set(sources.get(source) ?? []);
      if (pressed) {next.add(action);} else {next.delete(action);}
      if (next.size) {sources.set(source, next);} else {sources.delete(source);}
      sync();
    },
    releaseAll() {
      sources.clear();
      sync();
    },
  };
}

/** Polls the first connected standard gamepad on animation frames while active and focused. */
export function installGamepadPoller(
  realm: Window,
  readPads: () => readonly (Gamepad | null)[] | ArrayLike<Gamepad | null>,
  onPad: (pad: Gamepad | undefined) => void,
  active: () => boolean,
  onDispose?: () => void,
) {
  let paused = true, stopped = false, frame = 0;
  const release = () => onPad(undefined);
  const hidden = () => {if (realm.document.hidden) {release();}};
  const tick = () => {
    if (stopped) {return;}
    const pad = !paused && active() && realm.document.hasFocus() && !realm.document.hidden
      ? Array.from(readPads()).find(item => item?.connected && item.mapping === "standard") ?? undefined
      : undefined;
    onPad(pad);
    frame = realm.requestAnimationFrame(tick);
  };
  realm.addEventListener("blur", release);
  realm.document.addEventListener("visibilitychange", hidden);
  frame = realm.requestAnimationFrame(tick);
  return {
    pause() {paused = true; release();},
    resume() {paused = false;},
    dispose() {
      if (stopped) {return;}
      stopped = true;
      realm.cancelAnimationFrame(frame);
      realm.removeEventListener("blur", release);
      realm.document.removeEventListener("visibilitychange", hidden);
      try {release();}
      finally {onDispose?.();}
    },
  };
}

/** Reads standard gamepad buttons and left-stick cardinal directions into an action set. */
export function readDirectionalGamepadActions<A extends string>(
  pad: Gamepad | undefined,
  buttons: readonly (A | null)[],
  directions: {readonly up: A; readonly down: A; readonly left: A; readonly right: A},
): Set<A> {
  const desired = new Set<A>();
  if (!pad) {return desired;}
  buttons.forEach((action, index) => {
    if (action && (pad.buttons[index]?.pressed || (pad.buttons[index]?.value ?? 0) >= 0.5)) {
      desired.add(action);
    }
  });
  if ((pad.axes[0] ?? 0) <= -0.55) {desired.add(directions.left);}
  if ((pad.axes[0] ?? 0) >= 0.55) {desired.add(directions.right);}
  if ((pad.axes[1] ?? 0) <= -0.55) {desired.add(directions.up);}
  if ((pad.axes[1] ?? 0) >= 0.55) {desired.add(directions.down);}
  return desired;
}

/** Installs a standard gamepad poller using the window's navigator.getGamepads(). */
export function installWindowGamepad<A extends string>(
  realm: Window,
  readActions: (pad: Gamepad | undefined) => Iterable<A>,
  replace: (actions: Iterable<A>) => void,
  active: () => boolean,
) {
  const nav = realm.navigator;
  const source = typeof nav.getGamepads === "function" ? nav.getGamepads.bind(nav) : () => [];
  return installGamepadPoller(realm, source, pad => replace(readActions(pad)), active);
}
