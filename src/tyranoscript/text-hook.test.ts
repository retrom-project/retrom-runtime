import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {afterEach, describe, expect, it, vi} from "vitest";
import {createTyranoTextHookController} from "./text-hook.js";

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
});

describe("TyranoScript runtime TextHook and CJK font priority", () => {
  it("injects CJK font-priority CSS, hooks runtime tags safely, and restores cleanly on dispose", () => {
    const seen: Record<string, unknown[]> = {text: [], glink: [], ptext: [], chara: []};
    const origText = (pm: Record<string, unknown>) => {seen.text.push(pm);};
    const origGlink = (pm: Record<string, unknown>) => {seen.glink.push(pm);};
    const origPtext = (pm: Record<string, unknown>) => {seen.ptext.push(pm);};
    const origChara = (pm: Record<string, unknown>) => {seen.chara.push({...pm});};
    const kag = {
      stat: {
        is_script: false,
        jcharas: {あかね: "akane"},
        charas: {akane: {jname: "あかね"}},
      },
      ftag: {
        master_tag: {
          text: {start: origText},
          glink: {start: origGlink},
          ptext: {start: origPtext},
          chara_ptext: {start: origChara},
        },
      },
    };
    const controller = createTyranoTextHookController(window);
    controller.attach(kag);
    controller.set({
      version: 1,
      fontPriority: true,
      speakers: {あかね: "茜", 謎の声: "神秘声音"},
      byId: {},
      byText: {"こんにちは": "你好", "はい": "是的", "ステータス": "状态"},
    });

    const style = document.getElementById("retrom-text-hook-font");
    expect(style).not.toBeNull();
    expect(style?.textContent).toContain("Noto Sans SC");

    kag.ftag.master_tag.text.start({val: "こんにちは"});
    kag.stat.is_script = true;
    kag.ftag.master_tag.text.start({val: "こんにちは"});
    kag.stat.is_script = false;
    kag.ftag.master_tag.glink.start({text: "はい"});
    kag.ftag.master_tag.ptext.start({text: " ステータス "});
    kag.ftag.master_tag.chara_ptext.start({name: "akane"});
    kag.ftag.master_tag.chara_ptext.start({name: "謎の声"});

    expect(seen.text).toEqual([{val: "你好"}, {val: "こんにちは"}]);
    expect(seen.glink).toEqual([{text: "是的"}]);
    expect(seen.ptext).toEqual([{text: " 状态 "}]);
    expect(kag.stat.charas.akane.jname).toBe("茜");
    expect(seen.chara).toEqual([{name: "akane"}, {name: "神秘声音"}]);

    controller.set({version: 1, fontPriority: false, speakers: {}, byId: {}, byText: {}});
    expect(document.getElementById("retrom-text-hook-font")).toBeNull();

    controller.dispose();
    expect(kag.ftag.master_tag.text.start).toBe(origText);
    expect(kag.ftag.master_tag.glink.start).toBe(origGlink);
    expect(kag.ftag.master_tag.ptext.start).toBe(origPtext);
    expect(kag.ftag.master_tag.chara_ptext.start).toBe(origChara);
  });

  it("handles SET_TEXT_HOOK and CLEANUP over the compiled isolated TyranoScript bridge", async () => {
    let requestId = 0;
    const listeners = new Map<string, (event: unknown) => void>();
    const replies: Array<{requestId: number; type: string; body: Record<string, unknown>}> = [];
    const rendered: string[] = [];
    const kag = {
      tmp: {ready_audio: true},
      event: {},
      layer: {},
      config: {},
      chara: {},
      ftag: {
        array_tag: [{name: "s"}],
        current_order_index: 0,
        master_tag: {
          text: {start(pm: Record<string, unknown>) {rendered.push(String(pm.val ?? ""));}},
        },
      },
      key_mouse: {util: {canShowMenu: () => true}},
      menu: {snapSave() {}, loadGameData() {}},
      stat: {f: {}, current_scenario: "first.ks", is_script: false},
    };
    const parent = {postMessage() {}};
    const port = {
      onmessage: null as null | ((event: {data: unknown}) => void),
      postMessage: (reply: {requestId: number; type: string; body: Record<string, unknown>}) => replies.push(reply),
      start() {},
      close() {},
    };
    const global = {
      document, parent, TYRANO: {kag}, Event: window.Event,
      navigator: {userActivation: {isActive: true, hasBeenActive: true}},
      performance: {now: () => 0},
      getComputedStyle: window.getComputedStyle.bind(window),
      addEventListener: (name: string, callback: (event: unknown) => void) => listeners.set(name, callback),
      removeEventListener() {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() {},
      setInterval: () => 1,
      clearInterval() {},
    };
    runInNewContext(readFileSync("assets/runtime/tyranoscript/bridge.js", "utf8"), {window: global, TextEncoder, TextDecoder});
    const identity = {sessionId: "session", nonce: "abcdefghijklmnop", protocolVersion: 1};
    listeners.get("message")?.({
      source: parent,
      origin: "https://host.example",
      ports: [port],
      data: {...identity, parentOrigin: "https://host.example", type: "GAME_RUNTIME_TYRANOSCRIPT_CONNECT"},
    });

    const send = async (type: string, body: Record<string, unknown>) => {
      const id = ++requestId;
      port.onmessage?.({data: {...identity, requestId: id, type, body}});
      await vi.waitFor(() => expect(replies.find(reply => reply.requestId === id)).toBeDefined());
      return replies.find(reply => reply.requestId === id)!;
    };

    const bad = await send("SET_TEXT_HOOK", {textHook: {version: 99}});
    expect(bad.type).toBe("ERROR");
    expect(bad.body).toEqual({code: "TYRANOSCRIPT_PROTOCOL_INVALID"});

    const ok = await send("SET_TEXT_HOOK", {
      textHook: {version: 1, fontPriority: true, speakers: {}, byId: {}, byText: {おはよう: "早上好"}},
    });
    expect(ok.type).toBe("SET_TEXT_HOOK_RESULT");
    expect(document.getElementById("retrom-text-hook-font")).not.toBeNull();

    kag.ftag.master_tag.text.start({val: "おはよう"});
    expect(rendered).toEqual(["早上好"]);

    const cleanup = await send("CLEANUP", {});
    expect(cleanup.type).toBe("CLEANUP_RESULT");
    expect(document.getElementById("retrom-text-hook-font")).toBeNull();
  });
});
