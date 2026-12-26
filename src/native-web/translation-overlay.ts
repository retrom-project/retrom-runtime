import {decodeRetromTextHookBinary, isRetromTextHookBinary} from "../translation/text-hook.js";

const maximumDictionaryBytes = 64 * 1024 * 1024;
const speakerPrefixPattern = /^([□■〼]?【)([^【】]+)(】)(.*)$/su;
const bgPrefixPattern = /^([□■〼])(.+)$/su;
const escapeCodePattern = /((?:\\[A-Za-z_][A-Za-z0-9_]*\[[^\]]*\]|\\[A-Za-z]{1,2}(?![A-Za-z0-9_[])|\\[.$|!><^{}\\]|\\(?![A-Za-z0-9_]))+)/u;
const edgeWhitespacePattern = /^([\s\u3000]*)(.*?)([\s\u3000]*)$/su;
const leadingCloseBracketPattern = /^([】」』）\s\u3000]+)(.+)$/su;
const cssFontSizePattern = /^((?:(?:italic|oblique|normal|bold|bolder|lighter|\d{3})\s+)*\d+(?:\.\d+)?(?:px|pt|em|rem|%)\s+)(.+)$/iu;
const scFontPrefix = '"Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Source Han Sans SC", "Noto Sans CJK SC", "WenQuanYi Micro Hei", "Droid Sans Fallback"';
const scPrioritizedPrimaryFonts = new Set([
  "gamefont",
  "rmmz-mainfont",
  "sans-serif",
  "serif",
  "system-ui",
  "arial",
  "verdana",
  "helvetica",
  "helvetica neue",
  "tahoma",
  "meiryo",
  "yu gothic",
  "yugothic",
  "ms pgothic",
  "ms gothic",
  "hiragino kaku gothic pron",
  "hiragino sans",
  "vl gothic",
  "vl pgothic",
  "simhei",
  "heiti tc",
  "dotum",
  "applegothic",
]);
const translatedValuesCache = new WeakMap<RpgTranslationDictionary, ReadonlySet<string>>();
const emptyDictionary: RpgTranslationDictionary = new Map();

export type RpgTranslationDictionary = ReadonlyMap<string, string>;

export type RpgTranslationOverlay = {
  dict: RpgTranslationDictionary;
  speakers: RpgTranslationDictionary;
  fontPriority: boolean;
};

type AnyRecord = Record<string, unknown>;

export type RpgTranslationGlobal = {
  DataManager?: {onLoad?: (object: unknown) => unknown};
  Game_Message?: {prototype?: {
    allText?: () => unknown;
    setChoices?: (choices: unknown, ...rest: unknown[]) => unknown;
    setSpeakerName?: (speakerName: unknown, ...rest: unknown[]) => unknown;
  }};
  Game_System?: {prototype?: {
    mainFontFace?: () => unknown;
  }};
  Window_NameBox?: {prototype?: {
    setName?: (name: unknown, ...rest: unknown[]) => unknown;
  }};
  Window_Base?: {prototype?: {
    actorName?: (...args: unknown[]) => unknown;
    partyMemberName?: (...args: unknown[]) => unknown;
    standardFontFace?: () => unknown;
    processNormalCharacter?: (textState: unknown, ...rest: unknown[]) => unknown;
    convertEscapeCharacters?: (text: unknown, ...rest: unknown[]) => unknown;
    drawText?: (text: unknown, ...rest: unknown[]) => unknown;
    drawTextEx?: (text: unknown, ...rest: unknown[]) => unknown;
  }};
  Bitmap?: {prototype?: {
    _makeFontNameText?: () => unknown;
  }};
  Graphics?: {
    isFontLoaded?: (name: unknown) => unknown;
  };
  $dataSystem?: AnyRecord | null;
  $dataActors?: unknown[] | null;
  $dataClasses?: unknown[] | null;
  $dataSkills?: unknown[] | null;
  $dataItems?: unknown[] | null;
  $dataWeapons?: unknown[] | null;
  $dataArmors?: unknown[] | null;
  $dataEnemies?: unknown[] | null;
  $dataStates?: unknown[] | null;
  $dataMapInfos?: unknown[] | null;
  $dataMap?: AnyRecord | null;
};

type LookupContext = {
  dict: RpgTranslationDictionary;
  speakers: RpgTranslationDictionary;
  dictVals: ReadonlySet<string>;
  speakerVals: ReadonlySet<string> | null;
};

function isArrayBuffer(value: unknown): value is ArrayBuffer {
  return value instanceof ArrayBuffer || Object.prototype.toString.call(value) === "[object ArrayBuffer]";
}

function buildDictionaryMap(record: Record<string, unknown>): Map<string, string> {
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries(record)) {
    if (typeof value !== "string") {throw new Error("RPG_TRANSLATION_OVERLAY_INVALID");}
    if (value !== "" && value !== key) {entries.set(key, value);}
  }
  return entries;
}

export function parseRpgTranslationOverlay(data: unknown): RpgTranslationOverlay | null {
  if (data === null || data === undefined) {return null;}
  if (!isArrayBuffer(data) || !data.byteLength || data.byteLength > maximumDictionaryBytes) {
    throw new Error("RPG_TRANSLATION_OVERLAY_INVALID");
  }
  const bytes = new Uint8Array(data);
  if (isRetromTextHookBinary(bytes)) {
    try {
      const hook = decodeRetromTextHookBinary(bytes);
      return {
        dict: buildDictionaryMap(hook.byText),
        speakers: buildDictionaryMap(hook.speakers),
        fontPriority: hook.fontPriority,
      };
    } catch {
      throw new Error("RPG_TRANSLATION_OVERLAY_INVALID");
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes));
  } catch {
    throw new Error("RPG_TRANSLATION_OVERLAY_INVALID");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("RPG_TRANSLATION_OVERLAY_INVALID");
  }
  return {
    dict: buildDictionaryMap(parsed as Record<string, unknown>),
    speakers: emptyDictionary,
    fontPriority: false,
  };
}

function translatedValuesFor(dict: RpgTranslationDictionary): ReadonlySet<string> {
  let values = translatedValuesCache.get(dict);
  if (!values) {
    values = new Set(dict.values());
    translatedValuesCache.set(dict, values);
  }
  return values;
}

function createLookupContext(
  dict: RpgTranslationDictionary,
  speakers: RpgTranslationDictionary = emptyDictionary,
): LookupContext {
  return {
    dict,
    speakers,
    dictVals: translatedValuesFor(dict),
    speakerVals: speakers.size ? translatedValuesFor(speakers) : null,
  };
}

function isAlreadyTranslated(text: string, ctx: LookupContext): boolean {
  return ctx.dictVals.has(text) || (ctx.speakerVals?.has(text) ?? false);
}

function lookupDirectOrTrimmed(text: string, table: RpgTranslationDictionary, ctx: LookupContext): string | null {
  if (isAlreadyTranslated(text, ctx)) {return text;}
  const direct = table.get(text);
  if (direct !== undefined) {return direct;}
  const match = edgeWhitespacePattern.exec(text);
  if (!match) {return null;}
  const [, pre, core, post] = match;
  if (!core) {return null;}
  if (isAlreadyTranslated(core, ctx)) {return text;}
  const trimmed = table.get(core);
  if (trimmed !== undefined) {return `${pre}${trimmed}${post}`;}
  return null;
}

function lookupSpeakerThenDict(text: string, ctx: LookupContext): string | null {
  if (ctx.speakers.size) {
    const speakerHit = lookupDirectOrTrimmed(text, ctx.speakers, ctx);
    if (speakerHit !== null) {return speakerHit;}
  }
  return lookupDirectOrTrimmed(text, ctx.dict, ctx);
}

function translateSegment(segment: string, ctx: LookupContext, preferSpeakers = false): string | null {
  if (!segment) {return null;}
  const direct = preferSpeakers ? lookupSpeakerThenDict(segment, ctx) : lookupDirectOrTrimmed(segment, ctx.dict, ctx);
  if (direct !== null) {return direct;}
  const bracketMatch = leadingCloseBracketPattern.exec(segment);
  if (bracketMatch) {
    const [, lead, rest] = bracketMatch;
    const translatedRest = preferSpeakers
      ? lookupSpeakerThenDict(rest, ctx)
      : lookupDirectOrTrimmed(rest, ctx.dict, ctx);
    if (translatedRest !== null) {return `${lead}${translatedRest}`;}
  }
  if (!segment.includes("\n")) {return null;}
  const lines = segment.split("\n");
  let changed = false;
  const translatedLines = lines.map(line => {
    const translated = translateSegment(line, ctx, preferSpeakers);
    if (translated !== null && translated !== line) {changed = true; return translated;}
    return line;
  });
  return changed ? translatedLines.join("\n") : null;
}

function translateWithEscapes(text: string, ctx: LookupContext, preferSpeakers = false): string | null {
  const parts = text.split(escapeCodePattern);
  if (parts.length <= 1) {return null;}
  let changed = false;
  const out = parts.map((part, index) => {
    if (index % 2 === 1 || !part) {return part;}
    const translated = translateSegment(part, ctx, preferSpeakers);
    if (translated !== null && translated !== part) {changed = true; return translated;}
    return part;
  });
  return changed ? out.join("") : null;
}

function translateSpeakerInner(speaker: string, ctx: LookupContext): string {
  const direct = lookupSpeakerThenDict(speaker, ctx);
  if (direct !== null) {return direct;}
  const escaped = translateWithEscapes(speaker, ctx, true);
  if (escaped !== null) {return escaped;}
  return translateTextInternal(speaker, ctx);
}

function translatePrefixedText(text: string, ctx: LookupContext): string | null {
  const speakerMatch = speakerPrefixPattern.exec(text);
  if (speakerMatch) {
    const [, openBracket, speaker, closeBracket, body] = speakerMatch;
    const fullTag = `${openBracket}${speaker}${closeBracket}`;
    const directSpeakerTag = ctx.speakers.size ? lookupDirectOrTrimmed(fullTag, ctx.speakers, ctx) : null;
    const directSpeakerInner = directSpeakerTag === null && ctx.speakers.size
      ? lookupDirectOrTrimmed(speaker, ctx.speakers, ctx)
      : null;
    let translatedTag: string;
    if (directSpeakerTag !== null) {
      translatedTag = directSpeakerTag;
    } else if (directSpeakerInner !== null) {
      translatedTag = `${openBracket}${directSpeakerInner}${closeBracket}`;
    } else {
      const directDictTag = lookupDirectOrTrimmed(fullTag, ctx.dict, ctx);
      translatedTag = directDictTag !== null
        ? directDictTag
        : `${openBracket}${translateSpeakerInner(speaker, ctx)}${closeBracket}`;
    }
    const translatedBody = translateTextInternal(body, ctx);
    if (translatedTag !== fullTag || translatedBody !== body) {
      return `${translatedTag}${translatedBody}`;
    }
    return null;
  }
  const bgMatch = bgPrefixPattern.exec(text);
  if (bgMatch) {
    const [, prefix, body] = bgMatch;
    const translatedBody = translateTextInternal(body, ctx);
    if (translatedBody !== body) {return `${prefix}${translatedBody}`;}
  }
  return null;
}

function translateTextInternal(text: string, ctx: LookupContext): string {
  if (!text || (!ctx.dict.size && !ctx.speakers.size)) {return text;}
  const direct = lookupDirectOrTrimmed(text, ctx.dict, ctx);
  if (direct !== null) {return direct;}
  const prefixed = translatePrefixedText(text, ctx);
  if (prefixed !== null) {return prefixed;}
  if (text.includes("\n")) {
    const lines = text.split("\n");
    let changed = false;
    const translatedLines = lines.map(line => {
      const translated = translateTextInternal(line, ctx);
      if (translated !== line) {changed = true;}
      return translated;
    });
    if (changed) {return translatedLines.join("\n");}
  }
  const escaped = translateWithEscapes(text, ctx);
  if (escaped !== null) {return escaped;}
  return text;
}

function translateSpeakerInternal(text: string, ctx: LookupContext): string {
  if (!text || (!ctx.dict.size && !ctx.speakers.size)) {return text;}
  if (ctx.speakers.size) {
    const directSpeaker = lookupDirectOrTrimmed(text, ctx.speakers, ctx);
    if (directSpeaker !== null) {return directSpeaker;}
    const bracket = speakerPrefixPattern.exec(text);
    if (bracket && !bracket[4]) {
      const [, openBracket, speaker, closeBracket] = bracket;
      const inner = translateSpeakerInner(speaker, ctx);
      if (inner !== speaker) {return `${openBracket}${inner}${closeBracket}`;}
    }
    const escapedSpeaker = translateWithEscapes(text, ctx, true);
    if (escapedSpeaker !== null) {return escapedSpeaker;}
  }
  return translateTextInternal(text, ctx);
}

export function translateRpgText(
  text: string,
  dict: RpgTranslationDictionary,
  speakers: RpgTranslationDictionary = emptyDictionary,
): string {
  if (!text || (!dict.size && !speakers.size)) {return text;}
  return translateTextInternal(text, createLookupContext(dict, speakers));
}

export function translateRpgSpeaker(
  text: string,
  dict: RpgTranslationDictionary,
  speakers: RpgTranslationDictionary = emptyDictionary,
): string {
  if (!text || (!dict.size && !speakers.size)) {return text;}
  return translateSpeakerInternal(text, createLookupContext(dict, speakers));
}

function firstFontFamily(fontFace: string): string {
  return (fontFace.split(",")[0] ?? "").trim().replace(/^["']|["']$/gu, "").toLowerCase();
}

export function prioritizeScFontFace(fontFace: string): string {
  const trimmed = fontFace.trim();
  if (!trimmed) {return fontFace;}
  const primary = firstFontFamily(trimmed);
  if (primary === "noto sans sc" || !scPrioritizedPrimaryFonts.has(primary)) {
    return fontFace;
  }
  return `${scFontPrefix}, ${trimmed}`;
}

function prioritizeScFontCss(fontCss: string): string {
  const match = cssFontSizePattern.exec(fontCss);
  if (!match) {return fontCss;}
  const [, prefix, families] = match;
  const nextFamilies = prioritizeScFontFace(families);
  return nextFamilies === families ? fontCss : `${prefix}${nextFamilies}`;
}

function translateStringField(target: AnyRecord, key: string, ctx: LookupContext, preferSpeakers = false) {
  const value = target[key];
  if (typeof value === "string" && value) {
    target[key] = preferSpeakers ? translateSpeakerInternal(value, ctx) : translateTextInternal(value, ctx);
  }
}

function translateStringArray(value: unknown, ctx: LookupContext) {
  if (!Array.isArray(value)) {return;}
  for (let index = 0; index < value.length; index++) {
    if (typeof value[index] === "string" && value[index]) {
      value[index] = translateTextInternal(value[index] as string, ctx);
    }
  }
}

function translateObjectArrayFields(list: unknown, fields: readonly string[], ctx: LookupContext, speakerField?: string) {
  if (!Array.isArray(list)) {return;}
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {continue;}
    const record = item as AnyRecord;
    for (const field of fields) {
      translateStringField(record, field, ctx, field === speakerField);
    }
  }
}

function translateSystemObject(system: AnyRecord, ctx: LookupContext) {
  translateStringField(system, "gameTitle", ctx);
  translateStringField(system, "currencyUnit", ctx);
  for (const arrayKey of ["elements", "skillTypes", "weaponTypes", "armorTypes", "equipTypes"]) {
    translateStringArray(system[arrayKey], ctx);
  }
  const terms = system.terms;
  if (!terms || typeof terms !== "object" || Array.isArray(terms)) {return;}
  const termsRecord = terms as AnyRecord;
  for (const key of ["basic", "commands", "params"]) {translateStringArray(termsRecord[key], ctx);}
  const messages = termsRecord.messages;
  if (messages && typeof messages === "object" && !Array.isArray(messages)) {
    const msgRecord = messages as AnyRecord;
    for (const key of Object.keys(msgRecord)) {translateStringField(msgRecord, key, ctx);}
  }
}

function translateLoadedData(global: RpgTranslationGlobal, loaded: unknown, ctx: LookupContext) {
  if (!loaded || typeof loaded !== "object") {return;}
  if (loaded === global.$dataSystem) {
    translateSystemObject(loaded as AnyRecord, ctx);
    return;
  }
  if (loaded === global.$dataMap) {
    translateStringField(loaded as AnyRecord, "displayName", ctx);
    return;
  }
  if (loaded === global.$dataActors) {
    translateObjectArrayFields(loaded, ["name", "nickname", "profile"], ctx, "name");
    return;
  }
  const arrayRules: ReadonlyArray<[unknown, readonly string[]]> = [
    [global.$dataClasses, ["name"]],
    [global.$dataSkills, ["name", "description", "message1", "message2"]],
    [global.$dataItems, ["name", "description"]],
    [global.$dataWeapons, ["name", "description"]],
    [global.$dataArmors, ["name", "description"]],
    [global.$dataEnemies, ["name"]],
    [global.$dataStates, ["name", "message1", "message2", "message3", "message4"]],
    [global.$dataMapInfos, ["name"]],
  ];
  for (const [target, fields] of arrayRules) {
    if (loaded === target) {
      translateObjectArrayFields(loaded, fields, ctx);
      return;
    }
  }
}

function wrapDataManager(global: RpgTranslationGlobal, ctx: LookupContext, cleanups: Array<() => void>) {
  const manager = global.DataManager;
  if (!manager || typeof manager.onLoad !== "function") {return;}
  const original = manager.onLoad;
  manager.onLoad = function runtimeTranslatedOnLoad(object: unknown) {
    const result = original.call(this, object);
    translateLoadedData(global, object, ctx);
    return result;
  };
  cleanups.push(() => {manager.onLoad = original;});
}

function wrapGameMessage(global: RpgTranslationGlobal, ctx: LookupContext, cleanups: Array<() => void>) {
  const proto = global.Game_Message?.prototype;
  if (!proto) {return;}
  if (typeof proto.allText === "function") {
    const originalAllText = proto.allText;
    proto.allText = function runtimeTranslatedAllText() {
      const value = originalAllText.call(this);
      return typeof value === "string" ? translateTextInternal(value, ctx) : value;
    };
    cleanups.push(() => {proto.allText = originalAllText;});
  }
  if (typeof proto.setSpeakerName === "function") {
    const originalSpeaker = proto.setSpeakerName;
    proto.setSpeakerName = function runtimeTranslatedSpeaker(speakerName: unknown, ...rest: unknown[]) {
      const next = typeof speakerName === "string" ? translateSpeakerInternal(speakerName, ctx) : speakerName;
      return originalSpeaker.call(this, next, ...rest);
    };
    cleanups.push(() => {proto.setSpeakerName = originalSpeaker;});
  }
  if (typeof proto.setChoices === "function") {
    const originalChoices = proto.setChoices;
    proto.setChoices = function runtimeTranslatedChoices(choices: unknown, ...rest: unknown[]) {
      const next = Array.isArray(choices)
        ? choices.map(item => typeof item === "string" ? translateTextInternal(item, ctx) : item)
        : choices;
      return originalChoices.call(this, next, ...rest);
    };
    cleanups.push(() => {proto.setChoices = originalChoices;});
  }
}

function wrapNameBox(global: RpgTranslationGlobal, ctx: LookupContext, cleanups: Array<() => void>) {
  const proto = global.Window_NameBox?.prototype;
  if (!proto || typeof proto.setName !== "function") {return;}
  const originalSetName = proto.setName;
  proto.setName = function runtimeTranslatedSetName(name: unknown, ...rest: unknown[]) {
    const next = typeof name === "string" ? translateSpeakerInternal(name, ctx) : name;
    return originalSetName.call(this, next, ...rest);
  };
  cleanups.push(() => {proto.setName = originalSetName;});
}

function wrapWindowActorNames(proto: NonNullable<NonNullable<RpgTranslationGlobal["Window_Base"]>["prototype"]>, ctx: LookupContext, cleanups: Array<() => void>) {
  if (typeof proto.actorName === "function") {
    const originalActorName = proto.actorName;
    proto.actorName = function runtimeTranslatedActorName(...args: unknown[]) {
      const value = originalActorName.apply(this, args);
      return typeof value === "string" && value ? translateSpeakerInternal(value, ctx) : value;
    };
    cleanups.push(() => {proto.actorName = originalActorName;});
  }
  if (typeof proto.partyMemberName === "function") {
    const originalPartyMemberName = proto.partyMemberName;
    proto.partyMemberName = function runtimeTranslatedPartyMemberName(...args: unknown[]) {
      const value = originalPartyMemberName.apply(this, args);
      return typeof value === "string" && value ? translateSpeakerInternal(value, ctx) : value;
    };
    cleanups.push(() => {proto.partyMemberName = originalPartyMemberName;});
  }
}

type RpgTextState = {
  text?: string;
  index?: number;
  x?: number;
  y?: number;
  height?: number;
};

type RpgWindowDrawHost = {
  textWidth?: (text: string) => number;
  contents?: {drawText?: (text: string, x: number, y: number, maxWidth: number, lineHeight: number) => unknown};
};

function drawSurrogateCharacter(host: RpgWindowDrawHost, state: RpgTextState): boolean {
  if (typeof state.text !== "string" || typeof state.index !== "number") {return false;}
  const cp = state.text.codePointAt(state.index);
  if (cp === undefined || cp <= 0xffff) {return false;}
  if (typeof host.textWidth !== "function" || typeof host.contents?.drawText !== "function" ||
    typeof state.x !== "number" || typeof state.y !== "number" || typeof state.height !== "number") {
    return false;
  }
  const ch = String.fromCodePoint(cp);
  state.index += 2;
  const width = host.textWidth(ch);
  host.contents.drawText(ch, state.x, state.y, width * 2, state.height);
  state.x += width;
  return true;
}

function wrapSurrogateSafeProcessNormalCharacter(
  proto: NonNullable<NonNullable<RpgTranslationGlobal["Window_Base"]>["prototype"]>,
  cleanups: Array<() => void>,
) {
  if (typeof proto.processNormalCharacter !== "function") {return;}
  const original = proto.processNormalCharacter;
  proto.processNormalCharacter = function runtimeSurrogateSafeProcessNormalCharacter(textState: unknown, ...rest: unknown[]) {
    if (textState && typeof textState === "object" && drawSurrogateCharacter(this as RpgWindowDrawHost, textState as RpgTextState)) {
      return;
    }
    return original.call(this, textState, ...rest);
  };
  cleanups.push(() => {proto.processNormalCharacter = original;});
}

function wrapWindowBase(global: RpgTranslationGlobal, ctx: LookupContext, cleanups: Array<() => void>) {
  const proto = global.Window_Base?.prototype;
  if (!proto) {return;}
  let inDrawTextEx = false;
  let inConvertEscape = false;
  if (typeof proto.convertEscapeCharacters === "function") {
    const originalConvert = proto.convertEscapeCharacters;
    proto.convertEscapeCharacters = function runtimeTranslatedConvertEscape(text: unknown, ...rest: unknown[]) {
      if (inConvertEscape || typeof text !== "string") {return originalConvert.call(this, text, ...rest);}
      inConvertEscape = true;
      try {return originalConvert.call(this, translateTextInternal(text, ctx), ...rest);}
      finally {inConvertEscape = false;}
    };
    cleanups.push(() => {proto.convertEscapeCharacters = originalConvert;});
  }
  if (typeof proto.drawText === "function") {
    const originalDrawText = proto.drawText;
    proto.drawText = function runtimeTranslatedDrawText(text: unknown, ...rest: unknown[]) {
      const next = !inDrawTextEx && typeof text === "string" ? translateTextInternal(text, ctx) : text;
      return originalDrawText.call(this, next, ...rest);
    };
    cleanups.push(() => {proto.drawText = originalDrawText;});
  }
  if (typeof proto.drawTextEx === "function") {
    const originalDrawTextEx = proto.drawTextEx;
    proto.drawTextEx = function runtimeTranslatedDrawTextEx(text: unknown, ...rest: unknown[]) {
      const next = typeof text === "string" ? translateTextInternal(text, ctx) : text;
      const previous = inDrawTextEx;
      inDrawTextEx = true;
      try {return originalDrawTextEx.call(this, next, ...rest);}
      finally {inDrawTextEx = previous;}
    };
    cleanups.push(() => {proto.drawTextEx = originalDrawTextEx;});
  }
  wrapWindowActorNames(proto, ctx, cleanups);
  wrapSurrogateSafeProcessNormalCharacter(proto, cleanups);
}

function wrapStringResult(
  target: AnyRecord | undefined,
  method: string,
  transform: (value: string) => string,
  cleanups: Array<() => void>,
) {
  const original = target?.[method];
  if (!target || typeof original !== "function") {return;}
  const fn = original as (...args: unknown[]) => unknown;
  target[method] = function runtimeWrappedStringResult(...args: unknown[]) {
    const value = fn.apply(this, args);
    return typeof value === "string" && value ? transform(value) : value;
  };
  cleanups.push(() => {target[method] = original;});
}

function wrapFontPriority(global: RpgTranslationGlobal, cleanups: Array<() => void>) {
  wrapStringResult(global.Window_Base?.prototype as AnyRecord | undefined, "standardFontFace", prioritizeScFontFace, cleanups);
  wrapStringResult(global.Game_System?.prototype as AnyRecord | undefined, "mainFontFace", prioritizeScFontFace, cleanups);
  wrapStringResult(global.Bitmap?.prototype as AnyRecord | undefined, "_makeFontNameText", prioritizeScFontCss, cleanups);
}

export function installRpgTranslationOverlay(
  global: RpgTranslationGlobal,
  overlay: RpgTranslationOverlay | RpgTranslationDictionary,
): () => void {
  const normalized: RpgTranslationOverlay = typeof (overlay as RpgTranslationDictionary).get === "function"
    ? {dict: overlay as RpgTranslationDictionary, speakers: emptyDictionary, fontPriority: false}
    : overlay as RpgTranslationOverlay;
  if (!normalized.dict.size && !normalized.speakers.size && !normalized.fontPriority) {return () => {};}
  const cleanups: Array<() => void> = [];
  if (normalized.dict.size || normalized.speakers.size) {
    const ctx = createLookupContext(normalized.dict, normalized.speakers);
    wrapDataManager(global, ctx, cleanups);
    wrapGameMessage(global, ctx, cleanups);
    wrapNameBox(global, ctx, cleanups);
    wrapWindowBase(global, ctx, cleanups);
  }
  if (normalized.fontPriority) {
    wrapFontPriority(global, cleanups);
  }
  return () => {
    for (const cleanup of cleanups.reverse()) {cleanup();}
  };
}
