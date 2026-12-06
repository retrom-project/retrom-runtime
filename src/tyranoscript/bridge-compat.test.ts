import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {afterEach, describe, expect, it, vi} from "vitest";

function installTyranoBrowserStorage(global: Record<string, unknown>): () => void {
  const source = readFileSync("assets/runtime/tyranoscript/browser-storage.js", "utf8");
  return runInNewContext(source.replace("export function", "function") + "\ninstallTyranoBrowserStorage(global)", {global});
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("TyranoScript bridge compatibility & restore resilience", () => {
  it("corrects Tyrano v4 $.userenv() on desktop Linux Chrome while preserving real Android and cleans up", () => {
    const fakeGlobal: Record<string, unknown> = {
      navigator: {
        userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
        platform: "Linux x86_64",
      },
    };
    const release = installTyranoBrowserStorage(fakeGlobal);
    const jQuery: Record<string, unknown> = {};
    fakeGlobal.$ = jQuery;
    jQuery.userenv = () => "android";
    expect((jQuery.userenv as () => string)()).toBe("pc");

    // Real Android UA still returns "android".
    fakeGlobal.navigator = {
      userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36",
      platform: "Linux armv8l",
    };
    expect((jQuery.userenv as () => string)()).toBe("android");

    // Safe require('electron') shim works without defining process/module and fails for unknown modules.
    const req = fakeGlobal.require as (id: string) => Record<string, unknown>;
    expect(typeof req).toBe("function");
    expect(fakeGlobal.process).toBeUndefined();
    const electron = req("electron");
    const ipc = electron.ipcRenderer as {send: (ch: string) => void; sendSync: (ch: string) => unknown};
    expect(() => ipc.send("activate-steam-achievement")).not.toThrow();
    expect(ipc.sendSync("query")).toBeNull();
    expect(() => req("fs")).toThrow(/Cannot find module/u);

    release();
    expect(fakeGlobal.require).toBeUndefined();
    fakeGlobal.navigator = {
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0",
      platform: "Linux x86_64",
    };
    expect((jQuery.userenv as () => string)()).toBe("android");
  });

  it("unblocks Tyrano v4 stop_bgmovie when 0 videos exist and trims stacked videos to prevent double nextOrder", () => {
    const listeners = new Map<string, (event: unknown) => void>();
    let nextCalls = 0;
    const ftag = {
      array_tag: [{name: "stop_bgmovie"}, {name: "s"}],
      current_order_index: 0,
      master_tag: {
        playbgm: {start(_pm?: Record<string, unknown>) {}},
        stop_bgmovie: {
          start() {
            // Simulates v4: jQuery .animate invokes nextOrder once per remaining .tyrano_base video.
            for (const video of document.querySelectorAll(".tyrano_base video")) {
              video.remove();
              ftag.nextOrder();
            }
          },
        },
      },
      nextOrder() {
        nextCalls += 1;
        this.current_order_index += 1;
      },
    };
    const kag: Record<string, unknown> = {
      event: {}, layer: {}, ftag, tmp: {}, variable: {sf: {}}, key_mouse: {},
      menu: {snapSave() {}, loadGameData() {}}, stat: {current_scenario: "first.ks", f: {}},
    };
    for (const name of ["event", "layer", "ftag", "key_mouse", "menu"]) {
      (kag[name] as Record<string, unknown>).kag = kag;
    }
    const parent = {postMessage() {}}, port = {
      onmessage: null as null | ((event: {data: unknown}) => void),
      start() {},
      postMessage() {},
      close() {},
    };
    const global = {
      document, parent, TYRANO: {kag},
      navigator: {userActivation: {isActive: false, hasBeenActive: false}},
      getComputedStyle: window.getComputedStyle.bind(window),
      addEventListener: (name: string, callback: (event: unknown) => void) => listeners.set(name, callback),
      removeEventListener() {}, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
      requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    };
    runInNewContext(readFileSync("assets/runtime/tyranoscript/bridge.js", "utf8"),
      {window: global, TextEncoder, TextDecoder, ArrayBuffer, Event, MouseEvent});
    const identity = {sessionId: "session", nonce: "abcdefghijklmnop", protocolVersion: 1};
    listeners.get("message")?.({source: parent, origin: "https://host.example", ports: [port],
      data: {...identity, parentOrigin: "https://host.example", type: "GAME_RUNTIME_TYRANOSCRIPT_CONNECT"}});

    ftag.master_tag.stop_bgmovie.start();
    expect(nextCalls).toBe(1);
    expect(ftag.current_order_index).toBe(1);

    // When stacked bgmovies leave 2 videos in .tyrano_base, only 1 nextOrder() should fire.
    const base = document.createElement("div");
    base.className = "tyrano_base";
    base.append(document.createElement("video"), document.createElement("video"));
    document.body.append(base);
    ftag.current_order_index = 0;
    ftag.master_tag.stop_bgmovie.start();
    expect(nextCalls).toBe(2);
    expect(ftag.current_order_index).toBe(1);
    expect(document.querySelectorAll(".tyrano_base video")).toHaveLength(0);

    // Autoplay-blocked playbgm must NOT advance nextOrder() when called internally with stop:"true" (e.g. loadGameData).
    ftag.master_tag.playbgm.start({stop: "true", storage: "bgm.ogg"});
    expect(nextCalls).toBe(2);
    ftag.master_tag.playbgm.start({stop: "false", storage: "bgm.ogg"});
    expect(nextCalls).toBe(3);

    // When a Tyrano template uses #tyrano_base without class .tyrano_base and fades a video asynchronously,
    // stop_bgmovie must recognize the active video and must NOT trigger an extra immediate nextOrder().
    const idBase = document.createElement("div");
    idBase.id = "tyrano_base";
    const asyncVideo = document.createElement("video");
    idBase.append(asyncVideo);
    document.body.append(idBase);
    ftag.current_order_index = 0;
    ftag.master_tag.stop_bgmovie.start();
    expect(nextCalls).toBe(3);
  });

  it("skips a blocking intro movie video inside #tyrano_base so cross-instance restore completes", async () => {
    vi.useFakeTimers();
    const base = document.createElement("div");
    base.id = "tyrano_base";
    const video = document.createElement("video");
    base.append(video);
    document.body.append(base);

    const listeners = new Map<string, (event: unknown) => void>();
    const replies: {requestId: number; type: string; body: unknown}[] = [];
    const ftag = {
      array_tag: [{name: "movie", pm: {skip: "true"}}, {name: "s", pm: {}}],
      current_order_index: 0,
    };
    video.addEventListener("click", () => {
      video.remove();
      ftag.current_order_index = 1;
    });
    const snapshot = {
      title: "saved", save_date: "today", img_data: "", layer: {}, current_order_index: 4,
      stat: {current_scenario: "story.ks", f: {counter: 1}},
    };
    const loadGameData = vi.fn((saved: typeof snapshot) => {
      kag.stat = saved.stat;
      ftag.array_tag = Array.from({length: 6}, () => ({name: "p", pm: {}}));
      ftag.current_order_index = saved.current_order_index + 1;
    });
    const kag: Record<string, unknown> = {
      event: {}, layer: {}, ftag, tmp: {}, variable: {sf: {}}, key_mouse: {}, chara: {},
      on() {}, once() {}, off() {}, trigger() {},
      menu: {snapSave() {}, loadGameData}, stat: {current_scenario: "first.ks", f: {}},
    };
    for (const name of ["event", "layer", "ftag", "key_mouse", "menu", "chara"]) {
      (kag[name] as Record<string, unknown>).kag = kag;
    }
    const parent = {postMessage() {}}, port = {
      onmessage: null as null | ((event: {data: unknown}) => void),
      start() {},
      postMessage: (reply: typeof replies[number]) => replies.push(reply),
    };
    const global = {
      document, parent, TYRANO: {kag},
      navigator: {userActivation: {isActive: false, hasBeenActive: false}},
      getComputedStyle: window.getComputedStyle.bind(window),
      addEventListener: (name: string, callback: (event: unknown) => void) => listeners.set(name, callback),
      removeEventListener() {}, setTimeout, clearTimeout, setInterval: () => 1,
      requestAnimationFrame: () => 1, Event, MouseEvent,
    };
    runInNewContext(readFileSync("assets/runtime/tyranoscript/bridge.js", "utf8"),
      {window: global, TextEncoder, TextDecoder, ArrayBuffer, Event, MouseEvent});
    const identity = {sessionId: "session", nonce: "abcdefghijklmnop", protocolVersion: 1};
    listeners.get("message")?.({source: parent, origin: "https://host.example", ports: [port],
      data: {...identity, parentOrigin: "https://host.example", type: "GAME_RUNTIME_TYRANOSCRIPT_CONNECT"}});
    const encoded = new TextEncoder().encode(JSON.stringify({
      engine: "TYRANOSCRIPT", schemaVersion: 1, snapshot, systemVariables: {counter: 1},
    }));
    const data = new ArrayBuffer(encoded.byteLength);
    new Uint8Array(data).set(encoded);
    port.onmessage?.({data: {...identity, requestId: 1, type: "RESTORE", body: {data}}});
    await vi.advanceTimersByTimeAsync(64);
    expect(loadGameData).toHaveBeenCalledOnce();
    expect(replies).toContainEqual(expect.objectContaining({requestId: 1, type: "RESTORE_RESULT"}));
  });

  it("does not trigger restore during [iscript] text tags or active transitions/animations", async () => {
    vi.useFakeTimers();
    const listeners = new Map<string, (event: unknown) => void>();
    const replies: {requestId: number; type: string; body: unknown}[] = [];
    const ftag = {
      array_tag: [{name: "text", pm: {}}, {name: "s", pm: {}}],
      current_order_index: 0,
    };
    const snapshot = {
      title: "saved", save_date: "today", img_data: "", layer: {}, current_order_index: 8,
      stat: {current_scenario: "akari/0.ks", f: {}},
    };
    const loadGameData = vi.fn((saved: typeof snapshot) => {
      kag.stat = saved.stat;
      ftag.array_tag = Array.from({length: 10}, () => ({name: "p", pm: {}}));
      ftag.current_order_index = saved.current_order_index + 1;
    });
    const kag: Record<string, unknown> = {
      event: {}, layer: {}, ftag, tmp: {num_anim: 0}, variable: {sf: {}}, key_mouse: {},
      menu: {snapSave() {}, loadGameData},
      stat: {current_scenario: "title.ks", is_script: true, is_stop: false, f: {}},
    };
    for (const name of ["event", "layer", "ftag", "key_mouse", "menu"]) {
      (kag[name] as Record<string, unknown>).kag = kag;
    }
    const parent = {postMessage() {}}, port = {
      onmessage: null as null | ((event: {data: unknown}) => void),
      start() {},
      postMessage: (reply: typeof replies[number]) => replies.push(reply),
    };
    const global = {
      document, parent, TYRANO: {kag},
      navigator: {userActivation: {isActive: false, hasBeenActive: false}},
      getComputedStyle: window.getComputedStyle.bind(window),
      addEventListener: (name: string, callback: (event: unknown) => void) => listeners.set(name, callback),
      removeEventListener() {}, setTimeout, clearTimeout, setInterval: () => 1,
      requestAnimationFrame: () => 1,
    };
    runInNewContext(readFileSync("assets/runtime/tyranoscript/bridge.js", "utf8"),
      {window: global, TextEncoder, TextDecoder, ArrayBuffer});
    const identity = {sessionId: "session", nonce: "abcdefghijklmnop", protocolVersion: 1};
    listeners.get("message")?.({source: parent, origin: "https://host.example", ports: [port],
      data: {...identity, parentOrigin: "https://host.example", type: "GAME_RUNTIME_TYRANOSCRIPT_CONNECT"}});
    const encoded = new TextEncoder().encode(JSON.stringify({
      engine: "TYRANOSCRIPT", schemaVersion: 1, snapshot, systemVariables: {},
    }));
    const data = new ArrayBuffer(encoded.byteLength);
    new Uint8Array(data).set(encoded);
    port.onmessage?.({data: {...identity, requestId: 1, type: "RESTORE", body: {data}}});

    // While inside [iscript] (tag.name === "text" with is_script=true), restore must wait.
    await vi.advanceTimersByTimeAsync(48);
    expect(loadGameData).not.toHaveBeenCalled();

    // A single-tick transient text tag that moves away before the next poll must not trigger restore.
    (kag.stat as Record<string, unknown>).is_script = false;
    await vi.advanceTimersByTimeAsync(16);
    expect(loadGameData).not.toHaveBeenCalled();

    // While an animation is in flight, restore must still wait.
    (kag.tmp as Record<string, unknown>).num_anim = 1;
    ftag.current_order_index = 1;
    await vi.advanceTimersByTimeAsync(48);
    expect(loadGameData).not.toHaveBeenCalled();

    // Once animations finish at [s], restore runs and completes.
    (kag.tmp as Record<string, unknown>).num_anim = 0;
    await vi.advanceTimersByTimeAsync(48);
    expect(loadGameData).toHaveBeenCalledOnce();
    expect(replies).toContainEqual(expect.objectContaining({requestId: 1, type: "RESTORE_RESULT"}));
  });
});
