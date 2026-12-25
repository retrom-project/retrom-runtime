import type {RetromTextHookJson} from "../translation/text-hook.js";

type TyranoTag = {
  start?: (pm: Record<string, unknown>, ...rest: unknown[]) => unknown;
};

type TyranoCharaEntry = {
  jname?: string;
};

type TyranoHookKag = {
  stat?: {
    is_script?: boolean | string;
    jcharas?: Record<string, string>;
    charas?: Record<string, TyranoCharaEntry>;
  };
  ftag?: {
    master_tag?: Record<string, TyranoTag | undefined>;
  };
};

type ActiveTextHook = {
  fontPriority: boolean;
  speakers: Map<string, string>;
  byText: Map<string, string>;
};

export interface TyranoTextHookController {
  attach(kag: TyranoHookKag | null | undefined): void;
  set(raw: unknown): void;
  dispose(): void;
}

const STYLE_ELEMENT_ID = "retrom-text-hook-font";
const CJK_FONT_PRIORITY_CSS = [
  ".message_inner, .message_inner span, .chara_name_area, .chara_name_area span,",
  ".glink_button, .tyrano_ptext, .backlog_area, .backlog_area span {",
  '  font-family: "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Source Han Sans SC", "Noto Sans CJK SC", sans-serif !important;',
  "}",
].join("\n");

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function readStringMap(raw: unknown): Map<string, string> {
  if (!isPlainObject(raw)) {throw new Error("TYRANOSCRIPT_PROTOCOL_INVALID");}
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "string") {throw new Error("TYRANOSCRIPT_PROTOCOL_INVALID");}
    if (key.length > 0 && value.length > 0 && value !== key) {out.set(key, value);}
  }
  return out;
}

function parseTextHookPayload(raw: unknown): ActiveTextHook | null {
  if (raw === null) {return null;}
  if (!isPlainObject(raw)) {throw new Error("TYRANOSCRIPT_PROTOCOL_INVALID");}
  const payload = raw as Partial<RetromTextHookJson>;
  if (payload.version !== 1 || typeof payload.fontPriority !== "boolean") {
    throw new Error("TYRANOSCRIPT_PROTOCOL_INVALID");
  }
  const speakers = readStringMap(payload.speakers);
  const byText = readStringMap(payload.byText);
  if (payload.byId !== undefined) {readStringMap(payload.byId);}
  return {fontPriority: payload.fontPriority, speakers, byText};
}

function lookupHook(hook: ActiveTextHook | null, text: string, includeSpeakers: boolean): string {
  if (!hook || !text) {return text;}
  const direct = hook.byText.get(text) ?? (includeSpeakers ? hook.speakers.get(text) : undefined);
  if (direct !== undefined) {return direct;}
  const trimmed = text.trim();
  if (trimmed && trimmed !== text) {
    const trimmedMatch = hook.byText.get(trimmed) ?? (includeSpeakers ? hook.speakers.get(trimmed) : undefined);
    if (trimmedMatch !== undefined) {return text.replace(trimmed, trimmedMatch);}
  }
  return text;
}

/**
 * Runtime TextHook + CJK font-priority controller for isolated TyranoScript frames.
 * Complements lazy `.ks` rewriting by enforcing a Simplified Chinese font fallback
 * stack over Japanese-only game webfonts and intercepting dynamic/runtime tag text.
 */
export function createTyranoTextHookController(global: Window): TyranoTextHookController {
  let activeHook: ActiveTextHook | null = null;
  let attachedKag: TyranoHookKag | null = null;
  let disposed = false;
  const wrappedTags = new Map<TyranoTag, NonNullable<TyranoTag["start"]>>();

  function removeFontStyle() {
    const existing = global.document?.getElementById?.(STYLE_ELEMENT_ID);
    if (existing) {
      if (typeof existing.remove === "function") {existing.remove();}
      else if (existing.parentNode) {existing.parentNode.removeChild(existing);}
    }
  }

  function syncFontStyle() {
    if (disposed || !activeHook?.fontPriority) {
      removeFontStyle();
      return;
    }
    const doc = global.document;
    if (!doc || typeof doc.createElement !== "function") {return;}
    const existing = doc.getElementById?.(STYLE_ELEMENT_ID);
    if (existing) {
      existing.textContent = CJK_FONT_PRIORITY_CSS;
      return;
    }
    const style = doc.createElement("style");
    style.id = STYLE_ELEMENT_ID;
    style.textContent = CJK_FONT_PRIORITY_CSS;
    const host = doc.head || doc.documentElement;
    if (host && typeof host.appendChild === "function") {
      host.appendChild(style);
    }
  }

  function wrapTag(
    tag: TyranoTag | undefined,
    transform: (pm: Record<string, unknown>, kag: TyranoHookKag) => Record<string, unknown>,
    kag: TyranoHookKag,
  ) {
    if (!tag || typeof tag.start !== "function" || wrappedTags.has(tag)) {return;}
    const original = tag.start;
    wrappedTags.set(tag, original);
    tag.start = function hookedTyranoTagStart(this: unknown, pm: Record<string, unknown>, ...rest: unknown[]) {
      const nextPm = activeHook && isPlainObject(pm) ? transform(pm, kag) : pm;
      return Reflect.apply(original, this, [nextPm, ...rest]);
    };
  }

  function installTagHooks(kag: TyranoHookKag) {
    const tags = kag.ftag?.master_tag;
    if (!tags) {return;}
    wrapTag(tags.text, (pm, currentKag) => {
      if (currentKag.stat?.is_script === true || currentKag.stat?.is_script === "true") {return pm;}
      if (typeof pm.val !== "string" || !pm.val) {return pm;}
      const translated = lookupHook(activeHook, pm.val, false);
      return translated === pm.val ? pm : {...pm, val: translated};
    }, kag);
    for (const key of ["glink", "ptext"] as const) {
      wrapTag(tags[key], pm => {
        if (typeof pm.text !== "string" || !pm.text) {return pm;}
        const translated = lookupHook(activeHook, pm.text, false);
        return translated === pm.text ? pm : {...pm, text: translated};
      }, kag);
    }
    wrapTag(tags.chara_ptext, (pm, currentKag) => {
      if (typeof pm.name !== "string" || !pm.name) {return pm;}
      const stat = currentKag.stat;
      const charaKey = stat?.jcharas?.[pm.name] ?? pm.name;
      const chara = stat?.charas?.[charaKey];
      if (chara && typeof chara.jname === "string") {
        const mapped = lookupHook(activeHook, chara.jname, true);
        if (mapped !== chara.jname) {chara.jname = mapped;}
        return pm;
      }
      const mapped = lookupHook(activeHook, pm.name, true);
      return mapped === pm.name ? pm : {...pm, name: mapped};
    }, kag);
  }

  return {
    attach(kag) {
      if (disposed || !kag) {return;}
      attachedKag = kag;
      if (activeHook) {installTagHooks(kag);}
    },
    set(raw) {
      if (disposed) {return;}
      activeHook = parseTextHookPayload(raw);
      syncFontStyle();
      if (activeHook && attachedKag) {installTagHooks(attachedKag);}
    },
    dispose() {
      if (disposed) {return;}
      disposed = true;
      activeHook = null;
      attachedKag = null;
      for (const [tag, original] of wrappedTags) {tag.start = original;}
      wrappedTags.clear();
      removeFontStyle();
    },
  };
}
