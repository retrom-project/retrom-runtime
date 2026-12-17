const maximumDictionaryBytes = 32 * 1024 * 1024;
const speakerPrefixPattern = /^([□■〼]?【)([^【】]+)(】)(.*)$/su;
const bgPrefixPattern = /^([□■〼])(.+)$/su;
const escapeCodePattern = /((?:\\[A-Za-z_][A-Za-z0-9_]*\[[^\]]*\]|\\[A-Za-z]{1,2}(?![A-Za-z0-9_[])|\\[.$|!><^{}\\]|\\(?![A-Za-z0-9_]))+)/u;
const edgeWhitespacePattern = /^([\s\u3000]*)(.*?)([\s\u3000]*)$/su;
const leadingCloseBracketPattern = /^([】」』）\s\u3000]+)(.+)$/su;
const translatedValuesCache = new WeakMap<RpgTranslationDictionary, ReadonlySet<string>>();

export type RpgTranslationDictionary = ReadonlyMap<string, string>;

type AnyRecord = Record<string, unknown>;

export type RpgTranslationGlobal = {
  DataManager?: {onLoad?: (object: unknown) => unknown};
  Game_Message?: {prototype?: {
    allText?: () => unknown;
    setChoices?: (choices: unknown, ...rest: unknown[]) => unknown;
    setSpeakerName?: (speakerName: unknown, ...rest: unknown[]) => unknown;
  }};
  Window_NameBox?: {prototype?: {
    setName?: (name: unknown, ...rest: unknown[]) => unknown;
  }};
  Window_Base?: {prototype?: {
    convertEscapeCharacters?: (text: unknown, ...rest: unknown[]) => unknown;
    drawText?: (text: unknown, ...rest: unknown[]) => unknown;
    drawTextEx?: (text: unknown, ...rest: unknown[]) => unknown;
  }};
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

function isArrayBuffer(value: unknown): value is ArrayBuffer {
  return value instanceof ArrayBuffer || Object.prototype.toString.call(value) === "[object ArrayBuffer]";
}

export function parseRpgTranslationOverlay(data: unknown): RpgTranslationDictionary | null {
  if (data === null || data === undefined) {return null;}
  if (!isArrayBuffer(data) || !data.byteLength || data.byteLength > maximumDictionaryBytes) {
    throw new Error("RPG_TRANSLATION_OVERLAY_INVALID");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(new Uint8Array(data)));
  } catch {
    throw new Error("RPG_TRANSLATION_OVERLAY_INVALID");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("RPG_TRANSLATION_OVERLAY_INVALID");
  }
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== "string") {throw new Error("RPG_TRANSLATION_OVERLAY_INVALID");}
    if (value !== "" && value !== key) {entries.set(key, value);}
  }
  return entries;
}

function translatedValuesFor(dict: RpgTranslationDictionary): ReadonlySet<string> {
  let values = translatedValuesCache.get(dict);
  if (!values) {
    values = new Set(dict.values());
    translatedValuesCache.set(dict, values);
  }
  return values;
}

function lookupDirectOrTrimmed(text: string, dict: RpgTranslationDictionary, vals: ReadonlySet<string>): string | null {
  const direct = dict.get(text);
  if (direct !== undefined) {return direct;}
  if (vals.has(text)) {return text;}
  const match = edgeWhitespacePattern.exec(text);
  if (!match) {return null;}
  const [, pre, core, post] = match;
  if (!core) {return null;}
  const trimmed = dict.get(core);
  if (trimmed !== undefined) {return `${pre}${trimmed}${post}`;}
  if (vals.has(core)) {return text;}
  return null;
}

function translateSegment(segment: string, dict: RpgTranslationDictionary, vals: ReadonlySet<string>): string | null {
  if (!segment) {return null;}
  const direct = lookupDirectOrTrimmed(segment, dict, vals);
  if (direct !== null) {return direct;}
  const bracketMatch = leadingCloseBracketPattern.exec(segment);
  if (bracketMatch) {
    const [, lead, rest] = bracketMatch;
    const translatedRest = lookupDirectOrTrimmed(rest, dict, vals);
    if (translatedRest !== null) {return `${lead}${translatedRest}`;}
  }
  if (!segment.includes("\n")) {return null;}
  const lines = segment.split("\n");
  let changed = false;
  const translatedLines = lines.map(line => {
    const translated = translateSegment(line, dict, vals);
    if (translated !== null && translated !== line) {changed = true; return translated;}
    return line;
  });
  return changed ? translatedLines.join("\n") : null;
}

function translateWithEscapes(text: string, dict: RpgTranslationDictionary, vals: ReadonlySet<string>): string | null {
  const parts = text.split(escapeCodePattern);
  if (parts.length <= 1) {return null;}
  let changed = false;
  const out = parts.map((part, index) => {
    if (index % 2 === 1 || !part) {return part;}
    const translated = translateSegment(part, dict, vals);
    if (translated !== null && translated !== part) {changed = true; return translated;}
    return part;
  });
  return changed ? out.join("") : null;
}

function translatePrefixedText(text: string, dict: RpgTranslationDictionary, vals: ReadonlySet<string>): string | null {
  const speakerMatch = speakerPrefixPattern.exec(text);
  if (speakerMatch) {
    const [, openBracket, speaker, closeBracket, body] = speakerMatch;
    const fullTag = `${openBracket}${speaker}${closeBracket}`;
    const directTag = lookupDirectOrTrimmed(fullTag, dict, vals);
    const translatedTag = directTag !== null ? directTag : `${openBracket}${translateTextInternal(speaker, dict, vals)}${closeBracket}`;
    const translatedBody = translateTextInternal(body, dict, vals);
    if (translatedTag !== fullTag || translatedBody !== body) {
      return `${translatedTag}${translatedBody}`;
    }
    return null;
  }
  const bgMatch = bgPrefixPattern.exec(text);
  if (bgMatch) {
    const [, prefix, body] = bgMatch;
    const translatedBody = translateTextInternal(body, dict, vals);
    if (translatedBody !== body) {return `${prefix}${translatedBody}`;}
  }
  return null;
}

function translateTextInternal(text: string, dict: RpgTranslationDictionary, vals: ReadonlySet<string>): string {
  if (!text || !dict.size) {return text;}
  const direct = lookupDirectOrTrimmed(text, dict, vals);
  if (direct !== null) {return direct;}
  const prefixed = translatePrefixedText(text, dict, vals);
  if (prefixed !== null) {return prefixed;}
  const escaped = translateWithEscapes(text, dict, vals);
  if (escaped !== null) {return escaped;}
  if (!text.includes("\n")) {return text;}
  const lines = text.split("\n");
  let changed = false;
  const translatedLines = lines.map(line => {
    const translated = translateTextInternal(line, dict, vals);
    if (translated !== line) {changed = true;}
    return translated;
  });
  return changed ? translatedLines.join("\n") : text;
}

export function translateRpgText(text: string, dict: RpgTranslationDictionary): string {
  if (!text || !dict.size) {return text;}
  return translateTextInternal(text, dict, translatedValuesFor(dict));
}

function translateStringField(target: AnyRecord, key: string, dict: RpgTranslationDictionary) {
  const value = target[key];
  if (typeof value === "string" && value) {
    target[key] = translateRpgText(value, dict);
  }
}

function translateStringArray(value: unknown, dict: RpgTranslationDictionary) {
  if (!Array.isArray(value)) {return;}
  for (let index = 0; index < value.length; index++) {
    if (typeof value[index] === "string" && value[index]) {
      value[index] = translateRpgText(value[index] as string, dict);
    }
  }
}

function translateObjectArrayFields(list: unknown, fields: readonly string[], dict: RpgTranslationDictionary) {
  if (!Array.isArray(list)) {return;}
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {continue;}
    const record = item as AnyRecord;
    for (const field of fields) {translateStringField(record, field, dict);}
  }
}

function translateSystemObject(system: AnyRecord, dict: RpgTranslationDictionary) {
  translateStringField(system, "gameTitle", dict);
  translateStringField(system, "currencyUnit", dict);
  for (const arrayKey of ["elements", "skillTypes", "weaponTypes", "armorTypes", "equipTypes"]) {
    translateStringArray(system[arrayKey], dict);
  }
  const terms = system.terms;
  if (!terms || typeof terms !== "object" || Array.isArray(terms)) {return;}
  const termsRecord = terms as AnyRecord;
  for (const key of ["basic", "commands", "params"]) {translateStringArray(termsRecord[key], dict);}
  const messages = termsRecord.messages;
  if (messages && typeof messages === "object" && !Array.isArray(messages)) {
    const msgRecord = messages as AnyRecord;
    for (const key of Object.keys(msgRecord)) {translateStringField(msgRecord, key, dict);}
  }
}

function translateLoadedData(global: RpgTranslationGlobal, loaded: unknown, dict: RpgTranslationDictionary) {
  if (!loaded || typeof loaded !== "object") {return;}
  if (loaded === global.$dataSystem) {
    translateSystemObject(loaded as AnyRecord, dict);
    return;
  }
  if (loaded === global.$dataMap) {
    translateStringField(loaded as AnyRecord, "displayName", dict);
    return;
  }
  const arrayRules: ReadonlyArray<[unknown, readonly string[]]> = [
    [global.$dataActors, ["name", "nickname", "profile"]],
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
      translateObjectArrayFields(loaded, fields, dict);
      return;
    }
  }
}

function wrapDataManager(global: RpgTranslationGlobal, dict: RpgTranslationDictionary, cleanups: Array<() => void>) {
  const manager = global.DataManager;
  if (!manager || typeof manager.onLoad !== "function") {return;}
  const original = manager.onLoad;
  manager.onLoad = function runtimeTranslatedOnLoad(object: unknown) {
    const result = original.call(this, object);
    translateLoadedData(global, object, dict);
    return result;
  };
  cleanups.push(() => {manager.onLoad = original;});
}

function wrapGameMessage(global: RpgTranslationGlobal, dict: RpgTranslationDictionary, cleanups: Array<() => void>) {
  const proto = global.Game_Message?.prototype;
  if (!proto) {return;}
  if (typeof proto.allText === "function") {
    const originalAllText = proto.allText;
    proto.allText = function runtimeTranslatedAllText() {
      const value = originalAllText.call(this);
      return typeof value === "string" ? translateRpgText(value, dict) : value;
    };
    cleanups.push(() => {proto.allText = originalAllText;});
  }
  if (typeof proto.setSpeakerName === "function") {
    const originalSpeaker = proto.setSpeakerName;
    proto.setSpeakerName = function runtimeTranslatedSpeaker(speakerName: unknown, ...rest: unknown[]) {
      const next = typeof speakerName === "string" ? translateRpgText(speakerName, dict) : speakerName;
      return originalSpeaker.call(this, next, ...rest);
    };
    cleanups.push(() => {proto.setSpeakerName = originalSpeaker;});
  }
  if (typeof proto.setChoices === "function") {
    const originalChoices = proto.setChoices;
    proto.setChoices = function runtimeTranslatedChoices(choices: unknown, ...rest: unknown[]) {
      const next = Array.isArray(choices)
        ? choices.map(item => typeof item === "string" ? translateRpgText(item, dict) : item)
        : choices;
      return originalChoices.call(this, next, ...rest);
    };
    cleanups.push(() => {proto.setChoices = originalChoices;});
  }
}

function wrapNameBox(global: RpgTranslationGlobal, dict: RpgTranslationDictionary, cleanups: Array<() => void>) {
  const proto = global.Window_NameBox?.prototype;
  if (!proto || typeof proto.setName !== "function") {return;}
  const originalSetName = proto.setName;
  proto.setName = function runtimeTranslatedSetName(name: unknown, ...rest: unknown[]) {
    const next = typeof name === "string" ? translateRpgText(name, dict) : name;
    return originalSetName.call(this, next, ...rest);
  };
  cleanups.push(() => {proto.setName = originalSetName;});
}

function wrapWindowBase(global: RpgTranslationGlobal, dict: RpgTranslationDictionary, cleanups: Array<() => void>) {
  const proto = global.Window_Base?.prototype;
  if (!proto) {return;}
  let inDrawTextEx = false;
  let inConvertEscape = false;
  if (typeof proto.convertEscapeCharacters === "function") {
    const originalConvert = proto.convertEscapeCharacters;
    proto.convertEscapeCharacters = function runtimeTranslatedConvertEscape(text: unknown, ...rest: unknown[]) {
      if (inConvertEscape || typeof text !== "string") {return originalConvert.call(this, text, ...rest);}
      inConvertEscape = true;
      try {return originalConvert.call(this, translateRpgText(text, dict), ...rest);}
      finally {inConvertEscape = false;}
    };
    cleanups.push(() => {proto.convertEscapeCharacters = originalConvert;});
  }
  if (typeof proto.drawText === "function") {
    const originalDrawText = proto.drawText;
    proto.drawText = function runtimeTranslatedDrawText(text: unknown, ...rest: unknown[]) {
      const next = !inDrawTextEx && typeof text === "string" ? translateRpgText(text, dict) : text;
      return originalDrawText.call(this, next, ...rest);
    };
    cleanups.push(() => {proto.drawText = originalDrawText;});
  }
  if (typeof proto.drawTextEx === "function") {
    const originalDrawTextEx = proto.drawTextEx;
    proto.drawTextEx = function runtimeTranslatedDrawTextEx(text: unknown, ...rest: unknown[]) {
      const next = typeof text === "string" ? translateRpgText(text, dict) : text;
      const previous = inDrawTextEx;
      inDrawTextEx = true;
      try {return originalDrawTextEx.call(this, next, ...rest);}
      finally {inDrawTextEx = previous;}
    };
    cleanups.push(() => {proto.drawTextEx = originalDrawTextEx;});
  }
}

export function installRpgTranslationOverlay(global: RpgTranslationGlobal, dict: RpgTranslationDictionary): () => void {
  if (!dict.size) {return () => {};}
  const cleanups: Array<() => void> = [];
  wrapDataManager(global, dict, cleanups);
  wrapGameMessage(global, dict, cleanups);
  wrapNameBox(global, dict, cleanups);
  wrapWindowBase(global, dict, cleanups);
  return () => {
    for (const cleanup of cleanups.reverse()) {cleanup();}
  };
}
