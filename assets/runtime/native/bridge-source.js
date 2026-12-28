import {createRpgWebSaves} from "../../../src/native-web/game-saves.ts";
import {createRpgPluginFiles} from "../../../src/native-web/plugin-files.ts";
import {createPluginBuffer} from "../../../src/native-web/plugin-buffer.ts";
import {installRpgPluginTextXhr} from "../../../src/native-web/plugin-text-xhr.ts";
import {installRpgTranslationOverlay, parseRpgTranslationOverlay} from "../../../src/native-web/translation-overlay.ts";
import {createRpgVariableEditor, pageEditorEntries} from "../../../src/native-web/editor-variables.ts";
import {createRuntimeAudioObserver} from "../../../src/provider/audio-diagnostics.ts";
import {createResourceNetworkObserver} from "../../../src/provider/network-diagnostics.ts";

export function installRpgRuntimeNativeBridge(global, inputFilter) {
  "use strict";

  const PROTOCOL_VERSION = 1;
  const MAX_CONTROL_BYTES = 64 * 1024;
  const MAX_QUEUED_REQUESTS = 8;
  const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
  const EDITOR_CATEGORIES = Object.freeze([
    {id: "gold", label: "金币"}, {id: "items", label: "道具"},
    {id: "weapons", label: "武器"}, {id: "armors", label: "护甲"},
    {id: "variables", label: "变量"}, {id: "switches", label: "开关"},
    {id: "actors", label: "角色"}, {id: "skills", label: "技能"},
    {id: "states", label: "状态"}, {id: "classes", label: "职业"},
    {id: "party", label: "队伍成员"}, {id: "self_switches", label: "事件独立开关"},
  ]);
  const SELF_SWITCH_KEYS = Object.freeze(["A", "B", "C", "D"]);
  const ACTOR_FIELDS = Object.freeze([
    ["hp", "生命"], ["mp", "魔法"], ["tp", "TP"], ["level", "等级"], ["exp", "经验"],
    ["mhp", "最大生命"], ["mmp", "最大魔法"], ["atk", "攻击"],
    ["def", "防御"], ["mat", "魔法攻击"], ["mdf", "魔法防御"],
    ["agi", "敏捷"], ["luk", "幸运"],
  ]);
  inputFilter.onHostShortcut(shortcut => event("HOST_SHORTCUT", {shortcut}));
  const encoder = new TextEncoder();
  let launchId = null;
  let nonce = null;
  let parentOrigin = null;
  let port = null;
  let profile = null;
  let lastRequestId = 0;
  let requestPending = false;
  const controlQueue = [];
  let frameCount = 0;
  let engineReadySent = false;
  let sceneManagerHooked = false;
  let exitRequested = false;
  let nativeSaves = null;
  let closed = false;
  let pluginFiles = null;
  let translationDict = null;
  let restoreTranslationOverlay = null;
  const pluginReads = new Set();
  let inputDiagnostics = null;
  let audioDiagnosticsEnabled = false;
  const audioObserver = createRuntimeAudioObserver();
  audioObserver.observeWindow(global);
  let networkDiagnosticsEnabled = false;
  const networkObserver = createResourceNetworkObserver(global, {includeNavigation: true});
  let restoreViewport = null;
  const editorMapCache = new Map();
  const variableEditor = createRpgVariableEditor(() => global.$gameVariables,
    id => Number.isSafeInteger(id) && id > 0 && id < (global.$dataSystem?.variables?.length || 0));

  function ownKeys(value, expected, optional = []) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const keys = Object.keys(value);
    return expected.every(key => Object.hasOwn(value, key)) &&
      keys.every(key => expected.includes(key) || optional.includes(key));
  }


  function engine() {
    if (profile === "RPGMV") return "RPGMV";
    if (profile === "RPGMZ") return "RPGMZ";
    throw new Error("RPG_NATIVE_PROFILE_INVALID");
  }

  function envelope(requestId, type, body) {
    return { protocolVersion: PROTOCOL_VERSION, launchId, nonce, requestId, type, body };
  }

  function send(requestId, type, body, transfer) {
    if (!port) return;
    const message = envelope(requestId, type, body);
    if (encoder.encode(JSON.stringify(message)).byteLength > MAX_CONTROL_BYTES) {
      throw new Error("RPG_NATIVE_CONTROL_TOO_LARGE");
    }
    port.postMessage(message, transfer || []);
  }

  function event(type, body) {
    send(0, type, body);
  }

  function engineRuntimeReady() {
    const manager = global.SceneManager;
    const utils = global.Utils;
    const expectedName = profile === "RPGMV" ? "MV" : "MZ";
    return Boolean(manager && typeof manager.updateMain === "function" && global.DataManager &&
      global.StorageManager && utils && utils.RPGMAKER_NAME === expectedName);
  }

  async function screenshot() {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await new Promise((resolve) => global.requestAnimationFrame(resolve));
      try {
        const capture = screenshotCanvas();
        if (capture) return await encodeScreenshot(capture);
      } catch {
        // A newly restored WebGL scene may not have presented an extractable frame yet.
      }
    }
    throw new Error("PLAYER_SCREENSHOT_UNAVAILABLE");
  }

  function encodeScreenshot(capture) {
    return new Promise((resolve, reject) => {
      try {
        capture.canvas.toBlob((blob) => {
          if (!blob || !blob.size || blob.size > MAX_SCREENSHOT_BYTES) {
            capture.release();
            reject(new Error("PLAYER_SCREENSHOT_UNAVAILABLE"));
            return;
          }
          blob.arrayBuffer().then((data) => {
            capture.release();
            resolve({ data, mediaType: blob.type || "image/png" });
          }, (error) => {
            capture.release();
            reject(error);
          });
        }, "image/png");
      } catch (error) {
        capture.release();
        reject(error);
      }
    });
  }

  function screenshotCanvas() {
    const bitmapType = global.Bitmap;
    const scene = global.SceneManager && global.SceneManager._scene;
    if (bitmapType && typeof bitmapType.snap === "function" && scene) {
      const bitmap = bitmapType.snap(scene);
      const canvas = bitmap && bitmap.canvas;
      if (!canvas || typeof canvas.toBlob !== "function") {
        if (bitmap && typeof bitmap.destroy === "function") bitmap.destroy();
        throw new Error("PLAYER_SCREENSHOT_UNAVAILABLE");
      }
      return {
        canvas,
        release: function releaseBitmap() {
          if (typeof bitmap.destroy === "function") bitmap.destroy();
        },
      };
    }
    const canvas = global.document.querySelector("canvas");
    if (!canvas || typeof canvas.toBlob !== "function") return null;
    return { canvas, release: function releaseCanvas() {} };
  }

  function setPaused(paused) {
    const manager = global.SceneManager;
    if (!manager) throw new Error("RPG_RUNTIME_CONTROL_UNAVAILABLE");
    if (paused && typeof manager.stop === "function") manager.stop();
    if (!paused && typeof manager.resume === "function") manager.resume();
    else if (!paused && typeof manager.requestUpdate === "function") {
      manager._stopped = false;
      manager.requestUpdate();
    }
  }

  function setVolume(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1 ||
      !global.WebAudio || typeof global.WebAudio.setMasterVolume !== "function") {
      throw new Error("RPG_RUNTIME_CONTROL_UNAVAILABLE");
    }
    global.WebAudio.setMasterVolume(value);
  }

  function setVideoMode(mode) {
    if (mode !== "original" && mode !== "pixel" && mode !== "smooth") {
      throw new Error("RPG_RUNTIME_CONTROL_UNAVAILABLE");
    }
    const canvases = global.document && global.document.querySelectorAll("canvas");
    if (!canvases || !canvases.length) throw new Error("RPG_RUNTIME_CONTROL_UNAVAILABLE");
    const rendering = mode === "pixel" ? "pixelated" : "auto";
    for (const canvas of canvases) {
      if (!canvas || !canvas.style || typeof canvas.style.setProperty !== "function") {
        throw new Error("RPG_RUNTIME_CONTROL_UNAVAILABLE");
      }
      canvas.style.setProperty("image-rendering", rendering, "important");
    }
  }

  function editorReady() {
    return engineRuntimeReady() && global.$gameParty && global.$gameVariables &&
      global.$gameSwitches && global.$dataSystem && global.$gameMap &&
      typeof global.$gameMap.mapId === "function" && global.$gameMap.mapId() > 0;
  }

  function editorEntry(id, label, value, min, max) {
    const name = String(label || id).slice(0, 160);
    if (typeof value === "number" && Number.isSafeInteger(value)) {
      return {id, label: name, value, valueType: "number", min, max};
    }
    if (typeof value === "boolean") return {id, label: name, value, valueType: "boolean"};
    if (typeof value === "string" && value.length <= 500) {
      return {id, label: name, value, valueType: "text"};
    }
    return {id, label: name, value: null, valueType: "unsupported"};
  }

  function editorArrayRows(category) {
    const sources = {items: global.$dataItems, weapons: global.$dataWeapons, armors: global.$dataArmors};
    const source = sources[category];
    if (!Array.isArray(source)) throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
    const items = source.slice(1).filter((item) => item && Number.isSafeInteger(item.id) && item.id > 0);
    items.sort((left, right) => Number(Boolean(right.name && String(right.name).trim())) -
      Number(Boolean(left.name && String(left.name).trim())));
    return items.map((item) => {
      const name = String(item.name || "").trim();
      const fallback = category === "items" ? "道具" : category === "weapons" ? "武器" : "护甲";
      const maximum = global.$gameParty.maxItems(item);
      return editorEntry(String(item.id), name || `${fallback} ${item.id}`,
        global.$gameParty.numItems(item), 0, Number.isSafeInteger(maximum) ? maximum : 99);
    });
  }

  function editorActorRows(selectedActorId = null) {
    const party = global.$gameParty;
    if (typeof party.members !== "function") throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
    return party.members().flatMap((actor) => {
      if (!actor || typeof actor.actorId !== "function") return [];
      const actorId = actor.actorId();
      if (!Number.isSafeInteger(actorId) || actorId < 1) return [];
      if (selectedActorId !== null && actorId !== selectedActorId) return [];
      const actorName = typeof actor.name === "function" ? actor.name() : `#${actorId}`;
      return ACTOR_FIELDS.map(([field, name]) => {
        const parameter = ACTOR_FIELDS.findIndex(([candidate]) => candidate === field) - 5;
        const value = parameter >= 0 ? actor.param(parameter)
          : field === "exp" ? actor.currentExp() : actor[field];
        const maximum = parameter >= 0 ? actor.paramMax(parameter)
          : field === "hp" ? actor.mhp : field === "mp" ? actor.mmp
            : field === "tp" ? actor.maxTp() : field === "level" ? actor.maxLevel() : 999999999;
        return editorEntry(`${actorId}:${field}`, selectedActorId === null ? `${actorName} · ${name}` : name,
          value, field === "level" ? 1 : 0, Number.isSafeInteger(maximum) ? maximum : 999999999);
      });
    });
  }

  function editorPartyGroups(category, requiredMethod = null) {
    const party = global.$gameParty;
    if (!party || typeof party.members !== "function") return [];
    return party.members().flatMap((actor) => {
      if (!actor || typeof actor.actorId !== "function" ||
        requiredMethod && typeof actor[requiredMethod] !== "function") return [];
      const id = actor.actorId();
      if (!Number.isSafeInteger(id) || id < 1) return [];
      const name = typeof actor.name === "function" ? String(actor.name()).trim() : "";
      return [{id: `${category}:${id}`, label: (name || `角色 ${id}`).slice(0, 160)}];
    });
  }

  function editorRowsForActors(source, selectedActorId, requiredMethod, rows) {
    const party = global.$gameParty;
    if (typeof party.members !== "function" || !Array.isArray(source)) {
      throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
    }
    return party.members().flatMap((actor) => {
      if (!actor || typeof actor.actorId !== "function" ||
        typeof actor[requiredMethod] !== "function") return [];
      const actorId = actor.actorId();
      if (!Number.isSafeInteger(actorId) || actorId < 1 ||
        selectedActorId !== null && actorId !== selectedActorId) return [];
      const actorName = typeof actor.name === "function" ? actor.name() : `角色 ${actorId}`;
      return rows(actor, actorId, actorName);
    });
  }

  function editorSkillRows(selectedActorId = null) {
    const source = global.$dataSkills;
    return editorRowsForActors(source, selectedActorId, "isLearnedSkill", (actor, actorId, actorName) => {
      const skills = source.slice(1).filter((skill) => skill && Number.isSafeInteger(skill.id) &&
        skill.id > 0 && String(skill.name || "").trim());
      return skills.map((skill) => editorEntry(`${actorId}:${skill.id}`,
        selectedActorId === null ? `${actorName} · ${String(skill.name).trim()}` : String(skill.name).trim(),
        Boolean(actor.isLearnedSkill(skill.id))));
    });
  }

  function editorStateRows(selectedActorId = null) {
    const source = global.$dataStates;
    return editorRowsForActors(source, selectedActorId, "isStateAffected", (actor, actorId, actorName) => {
      const deathStateId = typeof actor.deathStateId === "function" ? actor.deathStateId() : 1;
      return source.slice(1).filter((state) => state && Number.isSafeInteger(state.id) &&
        state.id > 0 && state.id !== deathStateId).map((state) => {
        const name = String(state.name || "").trim() || `状态 ${state.id}`;
        return editorEntry(`${actorId}:${state.id}`,
          selectedActorId === null ? `${actorName} · ${name}` : name,
          Boolean(actor.isStateAffected(state.id)));
      });
    });
  }

  function editorClassRows(selectedActorId = null) {
    const source = global.$dataClasses;
    return editorRowsForActors(source, selectedActorId, "currentClass", (actor, actorId, actorName) => {
      const currentId = actor.currentClass()?.id;
      return source.slice(1).filter((gameClass) => gameClass &&
        Number.isSafeInteger(gameClass.id) && gameClass.id > 0).map((gameClass) => {
        const name = String(gameClass.name || "").trim() || `职业 ${gameClass.id}`;
        return editorEntry(`${actorId}:${gameClass.id}`,
          selectedActorId === null ? `${actorName} · ${name}` : name, gameClass.id === currentId);
      });
    });
  }

  function editorPartyMembers() {
    const party = global.$gameParty;
    const members = typeof party.allMembers === "function" ? party.allMembers() : party.members();
    if (!Array.isArray(members)) throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
    return members;
  }

  function editorPartyRows() {
    const source = global.$dataActors;
    if (!Array.isArray(source)) throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
    const members = editorPartyMembers();
    const positions = new Map(members.map((actor, index) => [actor.actorId(), index + 1]));
    return source.slice(1).filter((actor) => actor && Number.isSafeInteger(actor.id) && actor.id > 0)
      .map((actor) => {
        const position = positions.get(actor.id) || 0;
        const member = members.find((candidate) => candidate.actorId() === actor.id);
        const name = String(member && typeof member.name === "function" ? member.name() : actor.name || "").trim();
        return editorEntry(String(actor.id), name || `角色 ${actor.id}`, position, 0,
          position ? members.length : members.length + 1);
      }).sort((left, right) => Number(Boolean(right.value)) - Number(Boolean(left.value)) ||
        Number(left.value || 0) - Number(right.value || 0));
  }

  function editorRows(category) {
    if (!editorReady()) throw new Error("RPG_GAME_EDITOR_NOT_READY");
    const group = /^(actors|skills|states|classes):([1-9]\d*)$/u.exec(category);
    const groupCategory = group ? group[1] : null;
    const selectedActorId = group ? Number(group[2]) : null;
    if (!EDITOR_CATEGORIES.some((entry) => entry.id === category) &&
      (!group || !Number.isSafeInteger(selectedActorId) ||
        !editorPartyGroups(groupCategory, {skills: "isLearnedSkill", states: "isStateAffected",
          classes: "currentClass"}[groupCategory] || null)
          .some((entry) => entry.id === category))) {
      throw new Error("RPG_GAME_EDITOR_INVALID");
    }
    if (category === "gold") {
      const party = global.$gameParty;
      return [editorEntry("gold", "金币", party.gold(), 0, party.maxGold())];
    }
    if (category === "items" || category === "weapons" || category === "armors") {
      return editorArrayRows(category);
    }
    if (category === "skills" || groupCategory === "skills") return editorSkillRows(selectedActorId);
    if (category === "actors" || groupCategory === "actors") return editorActorRows(selectedActorId);
    if (category === "states" || groupCategory === "states") return editorStateRows(selectedActorId);
    if (category === "classes" || groupCategory === "classes") return editorClassRows(selectedActorId);
    if (category === "party") return editorPartyRows();
    if (category === "variables" || category === "switches") {
      const names = category === "variables" ? global.$dataSystem.variables : global.$dataSystem.switches;
      const owner = category === "variables" ? global.$gameVariables : global.$gameSwitches;
      if (!Array.isArray(names) || typeof owner.value !== "function") {
        throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
      }
      const named = [];
      const unnamed = [];
      names.slice(1).forEach((name, index) => {
        const id = index + 1;
        const value = owner.value(id);
        const fallback = category === "variables" ? "变量" : "开关";
        const displayName = String(name || "").trim();
        const row = category === "variables" ? variableEditor.entry(id, displayName || `${fallback} ${id}`)
          : editorEntry(String(id), displayName || `${fallback} ${id}`, value);
        (displayName ? named : unnamed).push(row);
      });
      return [...named, ...unnamed];
    }
    throw new Error("RPG_GAME_EDITOR_INVALID");
  }

  function editorList(body) {
    if (!body || typeof body.category !== "string" || typeof body.query !== "string" ||
      body.query.length > 80 || !Number.isSafeInteger(body.offset) || body.offset < 0 ||
      !Number.isSafeInteger(body.limit) || body.limit < 1 || body.limit > 40) {
      throw new Error("RPG_GAME_EDITOR_INVALID");
    }
    if (!editorReady()) throw new Error("RPG_GAME_EDITOR_NOT_READY");
    if (body.category.startsWith("variables:")) {
      return variableEditor.entries(body.category, body.query, body.offset, body.limit);
    }
    const query = body.query.trim().toLowerCase();
    const rows = editorRows(body.category).filter((row) =>
      !query || row.id.includes(query) || row.label.toLowerCase().includes(query));
    return pageEditorEntries(rows, body.offset, body.limit);
  }

  function editorPageRequest(body, withMap) {
    if (!body || typeof body.query !== "string" || body.query.length > 80 ||
      !Number.isSafeInteger(body.offset) || body.offset < 0 ||
      !Number.isSafeInteger(body.limit) || body.limit < 1 || body.limit > 40 ||
      withMap && !editorMapInfo(body.mapId)) throw new Error("RPG_GAME_EDITOR_INVALID");
    return body.query.trim().toLowerCase();
  }

  function editorMapInfo(mapId) {
    const infos = global.$dataMapInfos;
    return Number.isSafeInteger(mapId) && mapId > 0 && Array.isArray(infos) &&
      infos[mapId] && infos[mapId].id === mapId ? infos[mapId] : null;
  }

  function editorMapLabel(info) {
    return String(info.name || "").trim().slice(0, 160) || `地图 ${info.id}`;
  }

  function editorMapPage(body) {
    if (!editorReady()) throw new Error("RPG_GAME_EDITOR_NOT_READY");
    const query = editorPageRequest(body, false);
    const currentMapId = global.$gameMap.mapId();
    const current = editorMapInfo(currentMapId);
    if (!current) throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
    const maps = global.$dataMapInfos.slice(1).filter((info) => info && editorMapInfo(info.id))
      .map((info) => ({id: info.id, label: editorMapLabel(info)}))
      .filter((map) => !query || map.label.toLowerCase().includes(query) || String(map.id).includes(query));
    return {currentMapId, currentMapName: editorMapLabel(current),
      maps: maps.slice(body.offset, body.offset + body.limit),
      nextOffset: body.offset + body.limit < maps.length ? body.offset + body.limit : null};
  }

  async function editorMapData(mapId) {
    if (!editorMapInfo(mapId)) throw new Error("RPG_GAME_EDITOR_INVALID");
    if (global.$gameMap.mapId() === mapId && Array.isArray(global.$dataMap && global.$dataMap.events)) {
      return global.$dataMap;
    }
    if (editorMapCache.has(mapId)) return editorMapCache.get(mapId);
    const path = `data/Map${String(mapId).padStart(3, "0")}.json`;
    const response = await global.fetch(path, {credentials: "same-origin"});
    if (!response.ok) throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
    const data = await response.json();
    if (!data || !Array.isArray(data.events)) throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
    if (editorMapCache.size >= 3) editorMapCache.delete(editorMapCache.keys().next().value);
    editorMapCache.set(mapId, data);
    return data;
  }

  function editorEventRow(mapId, event) {
    const id = event.id;
    const switches = {};
    for (const key of SELF_SWITCH_KEYS) {
      switches[key] = Boolean(global.$gameSelfSwitches.value([mapId, id, key]));
    }
    const pageUses = (Array.isArray(event.pages) ? event.pages : []).flatMap((page, index) => {
      const conditions = page && page.conditions;
      return conditions && conditions.selfSwitchValid && SELF_SWITCH_KEYS.includes(conditions.selfSwitchCh)
        ? [{key: conditions.selfSwitchCh, page: index + 1, summary: editorPageSummary(page)}] : [];
    });
    return {id, label: String(event.name || "").trim().slice(0, 160) || `事件 ${id}`,
      x: Number.isSafeInteger(event.x) ? event.x : 0,
      y: Number.isSafeInteger(event.y) ? event.y : 0, switches, pageUses};
  }

  function editorPageSummary(page) {
    const commands = (Array.isArray(page.list) ? page.list : []).filter((command) => command && command.code > 0);
    const firstText = commands.find((command) => (command.code === 401 || command.code === 405) &&
      typeof command.parameters?.[0] === "string");
    const text = firstText && firstText.parameters[0].replace(/\s+/gu, " ").trim();
    if (text) return `首句：${text.slice(0, 100)}`;
    const hasImage = Boolean(page.image && (page.image.tileId > 0 || page.image.characterName));
    if (!commands.length) return hasImage ? "有图像，无事件指令" : "无图像、无事件指令";
    return hasImage ? "有图像和事件指令" : "无图像，有事件指令";
  }

  async function editorEventRows(mapId) {
    if (!global.$gameSelfSwitches || typeof global.$gameSelfSwitches.value !== "function") {
      throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
    }
    const data = await editorMapData(mapId);
    return data.events.slice(1).flatMap((event, index) => {
      if (!event || event.id !== index + 1) return [];
      const row = editorEventRow(mapId, event);
      return row.pageUses.length ? [row] : [];
    });
  }

  async function editorEventPage(body) {
    if (!editorReady()) throw new Error("RPG_GAME_EDITOR_NOT_READY");
    const query = editorPageRequest(body, true);
    const rows = (await editorEventRows(body.mapId)).filter((event) =>
      !query || event.label.toLowerCase().includes(query) || String(event.id).includes(query));
    return {events: rows.slice(body.offset, body.offset + body.limit),
      nextOffset: body.offset + body.limit < rows.length ? body.offset + body.limit : null};
  }

  async function editorSetSelfSwitch(body) {
    if (!editorReady()) throw new Error("RPG_GAME_EDITOR_NOT_READY");
    if (!body || !editorMapInfo(body.mapId) || !Number.isSafeInteger(body.eventId) || body.eventId < 1 ||
      !SELF_SWITCH_KEYS.includes(body.key) || typeof body.value !== "boolean" ||
      typeof global.$gameSelfSwitches?.setValue !== "function") throw new Error("RPG_GAME_EDITOR_INVALID");
    const rows = await editorEventRows(body.mapId);
    const event = rows.find((row) => row.id === body.eventId);
    if (!event || !event.pageUses.some((use) => use.key === body.key)) throw new Error("RPG_GAME_EDITOR_INVALID");
    global.$gameSelfSwitches.setValue([body.mapId, body.eventId, body.key], body.value);
    const actual = (await editorEventRows(body.mapId)).find((row) => row.id === body.eventId);
    if (actual.switches[body.key] !== body.value) throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
    return {event: actual};
  }

  function editorSet(body) {
    if (!body || typeof body.category !== "string" || typeof body.id !== "string" ||
      !/^[a-z0-9:_-]{1,60}$/u.test(body.id)) throw new Error("RPG_GAME_EDITOR_INVALID");
    if (body.category === "variables" || body.category.startsWith("variables:")) {
      if (!editorReady()) throw new Error("RPG_GAME_EDITOR_NOT_READY");
      const entry = variableEditor.set(body.category, body.id, body.value);
      if (body.category === "variables") {
        const name = global.$dataSystem.variables[Number(body.id)];
        entry.label = (String(name || "").trim() || `变量 ${body.id}`).slice(0, 160);
      }
      return {entry};
    }
    const entry = editorRows(body.category).find((row) => row.id === body.id);
    if (!entry || entry.valueType === "unsupported" ||
      (entry.valueType === "text" ? typeof body.value !== "string"
        : entry.valueType !== typeof body.value) ||
      entry.valueType === "number" && (!Number.isSafeInteger(body.value) ||
        body.value < entry.min || body.value > entry.max) ||
      entry.valueType === "text" && body.value.length > 500) {
      throw new Error("RPG_GAME_EDITOR_INVALID");
    }
    const value = body.value;
    if (body.category === "gold") {
      global.$gameParty.gainGold(value - global.$gameParty.gold());
    } else if (["items", "weapons", "armors"].includes(body.category)) {
      const source = {items: global.$dataItems, weapons: global.$dataWeapons, armors: global.$dataArmors}[body.category];
      const item = source[Number(body.id)];
      global.$gameParty.gainItem(item, value - global.$gameParty.numItems(item), false);
    } else if (body.category === "switches") {
      global.$gameSwitches.setValue(Number(body.id), value);
    } else if (body.category === "skills" || body.category.startsWith("skills:")) {
      const [actorId, skillId] = body.id.split(":").map(Number);
      const actor = global.$gameParty.members().find((candidate) => candidate.actorId() === actorId);
      if (!actor || typeof actor.learnSkill !== "function" ||
        typeof actor.forgetSkill !== "function") throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
      if (value) actor.learnSkill(skillId);
      else actor.forgetSkill(skillId);
    } else if (body.category === "states" || body.category.startsWith("states:")) {
      const [actorId, stateId] = body.id.split(":").map(Number);
      const actor = global.$gameParty.members().find((candidate) => candidate.actorId() === actorId);
      if (!actor || typeof actor.addState !== "function" ||
        typeof actor.removeState !== "function") throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
      if (value) actor.addState(stateId);
      else actor.removeState(stateId);
    } else if (body.category === "classes" || body.category.startsWith("classes:")) {
      if (value !== true) throw new Error("RPG_GAME_EDITOR_INVALID");
      const [actorId, classId] = body.id.split(":").map(Number);
      const actor = global.$gameParty.members().find((candidate) => candidate.actorId() === actorId);
      if (!actor || typeof actor.changeClass !== "function") throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
      actor.changeClass(classId, true);
    } else if (body.category === "party") {
      const actorId = Number(body.id);
      const members = editorPartyMembers();
      const position = members.findIndex((actor) => actor.actorId() === actorId);
      if (position < 0 && value === members.length + 1 &&
        typeof global.$gameParty.addActor === "function") global.$gameParty.addActor(actorId);
      else if (position >= 0 && value === 0 && members.length > 1 &&
        typeof global.$gameParty.removeActor === "function") global.$gameParty.removeActor(actorId);
      else if (position >= 0 && value >= 1 && Math.abs(value - position - 1) === 1 &&
        typeof global.$gameParty.swapOrder === "function") global.$gameParty.swapOrder(position, value - 1);
      else throw new Error("RPG_GAME_EDITOR_INVALID");
    } else {
      const [actorId, field] = body.id.split(":");
      const actor = global.$gameParty.members().find((candidate) => candidate.actorId() === Number(actorId));
      if (!actor) throw new Error("RPG_GAME_EDITOR_INVALID");
      const parameter = ACTOR_FIELDS.findIndex(([candidate]) => candidate === field) - 5;
      if (parameter >= 0) actor.addParam(parameter, value - actor.param(parameter));
      else if (field === "hp") actor.setHp(value);
      else if (field === "mp") actor.setMp(value);
      else if (field === "tp") actor.setTp(value);
      else if (field === "level") actor.changeLevel(value, false);
      else if (field === "exp") actor.changeExp(value, false);
      else throw new Error("RPG_GAME_EDITOR_INVALID");
    }
    const updated = editorRows(body.category).find((row) => row.id === body.id);
    if (!updated || (["states", "classes", "party"].some((category) =>
      body.category === category || body.category.startsWith(`${category}:`)) && updated.value !== value)) {
      throw new Error("RPG_GAME_EDITOR_UNAVAILABLE");
    }
    return {entry: updated};
  }

  // Optional diagnostics observe engine-bound events; they never poll or synthesize inputs.
  function startInputDiagnostics() {
    let active = true;
    let sequence = 0;
    let dropped = 0;
    let events = [];
    const held = new Map();
    const values = new Map();
    const removers = [];
    const record = (device, control, value, target, stage) => {
      if (!active) return;
      const key = `${device}:${control}`;
      if ((values.get(key) || 0) === value) return;
      const previous = held.get(key);
      if (value === 0) values.delete(key);
      else if (values.size < 128) values.set(key, value);
      else { dropped++; return; }
      const atMs = global.performance.now();
      const observation = {sequence: ++sequence, atMs, device, control, value, target, stage,
        reason: null, heldMs: !value && previous ? atMs - previous.atMs : null};
      if (value === 0) held.delete(key);
      else if (!previous) held.set(key, observation);
      events.push(observation);
      if (events.length > 64) { events.shift(); dropped++; }
    };
    const keyEvent = (event) => {
      if (event.repeat || !event.code) return;
      record("keyboard", event.code.slice(0, 40), event.type === "keydown" ? 1 : 0,
        null, "BROWSER");
    };
    const reset = () => {held.clear(); values.clear();};
    global.addEventListener("keydown", keyEvent, {capture: true, passive: true});
    global.addEventListener("keyup", keyEvent, {capture: true, passive: true});
    global.addEventListener("blur", reset);
    removers.push(() => {
      global.removeEventListener("keydown", keyEvent, true);
      global.removeEventListener("keyup", keyEvent, true);
      global.removeEventListener("blur", reset);
    });
    const input = global.Input;
    let gamepad = false;
    if (input && typeof input._updateGamepadState === "function") {
      const original = input._updateGamepadState;
      const observed = function (pad) {
        const result = original.call(this, pad);
        try {
          if (pad && pad.buttons) for (let index = 0; index < Math.min(32, pad.buttons.length); index++) {
            record(`gamepad:${pad.index}`, `Button ${index}`, pad.buttons[index].pressed ? 1 : 0,
              typeof this.gamepadMapper[index] === "string" ? this.gamepadMapper[index] : null, "DELIVERED");
          }
        } catch { /* Diagnostics cannot interrupt engine input. */ }
        return result;
      };
      try {
        input._updateGamepadState = observed;
        removers.push(() => {if (input._updateGamepadState === observed) input._updateGamepadState = original;});
        gamepad = true;
      } catch { /* Frozen engine input remains playable without diagnostics. */ }
    }
    return {
      read: () => ({events, held: [...held.values()], dropped, keyboard: true, gamepad, delivery: gamepad,
        focus: global.document.hasFocus() ? "GAME" : "UNFOCUSED", coreRead: false}),
      clear: () => {events = []; dropped = 0;},
      stop: () => {active = false; for (const remove of removers.reverse()) {try {remove();} catch { /* Keep later owners. */ }}},
    };
  }

  async function dispatch(message) {
    switch (message.type) {
    case "SET_HOST_SHORTCUT_POLICY":
      if (!ownKeys(message.body, ["policy"])) {throw new Error("PLAYER_HOST_SHORTCUT_POLICY_INVALID");}
      inputFilter.setHostShortcutPolicy(message.body.policy);
      return {type: "SET_HOST_SHORTCUT_POLICY_RESULT", body: {}};
    case "STATUS": return { type: "STATUS_RESULT", body: { availability: await nativeSaves.availability(), frameCount,
      ...(inputDiagnostics ? {inputDiagnostics: inputDiagnostics.read()} : {}),
      ...(audioDiagnosticsEnabled ? {audioDiagnostics: audioObserver.read()} : {}),
      ...(networkDiagnosticsEnabled ? {networkDiagnostics: networkObserver.read()} : {}) } };
    case "AUDIO_DIAGNOSTICS":
      if (typeof message.body.enabled !== "boolean") throw new Error("RPG_NATIVE_MESSAGE_INVALID");
      audioDiagnosticsEnabled = message.body.enabled;
      return {type: "AUDIO_DIAGNOSTICS_RESULT", body: {}};
    case "NETWORK_DIAGNOSTICS":
      if (typeof message.body.enabled !== "boolean") throw new Error("RPG_NATIVE_MESSAGE_INVALID");
      networkDiagnosticsEnabled = message.body.enabled;
      return {type: "NETWORK_DIAGNOSTICS_RESULT", body: networkDiagnosticsEnabled ? {networkDiagnostics: networkObserver.read()} : {}};
    case "INPUT_DIAGNOSTICS":
      if (typeof message.body.enabled !== "boolean") throw new Error("RPG_NATIVE_MESSAGE_INVALID");
      if (inputDiagnostics) inputDiagnostics.stop();
      inputDiagnostics = message.body.enabled ? startInputDiagnostics() : null;
      return {type: "INPUT_DIAGNOSTICS_RESULT", body: {}};
    case "CLEAR_INPUT_DIAGNOSTICS":
      if (inputDiagnostics) inputDiagnostics.clear();
      return {type: "CLEAR_INPUT_DIAGNOSTICS_RESULT", body: {}};
    case "SAVE": {
      const checkpoint = await nativeSaves.capture();
      return {type: "SAVE_RESULT", body: {data: checkpoint.bytes.buffer, screenshot: checkpoint.screenshot || null}};
    }
    case "ACKNOWLEDGE_SAVE":
      nativeSaves.acknowledge(message.body.bundle);
      return {type: "ACKNOWLEDGE_SAVE_RESULT", body: {availability: await nativeSaves.availability()}};
    case "SCREENSHOT": return { type: "SCREENSHOT_RESULT", body: await screenshot() };
    case "PAUSE": inputFilter.setPaused(true); setPaused(true); return { type: "PAUSE_RESULT", body: {} };
    case "RESUME": setPaused(false); inputFilter.setPaused(false); return { type: "RESUME_RESULT", body: {} };
    case "SET_TOUCH_GAMEPAD":
      if (!ownKeys(message.body, ["enabled", "stickMode"]) || typeof message.body.enabled !== "boolean" ||
        !["FIXED", "FLOATING"].includes(message.body.stickMode)) throw new Error("RPG_NATIVE_MESSAGE_INVALID");
      // RPG Maker reads touches on its own canvas; a floating stick stays within the stick itself.
      await inputFilter.setTouchGamepadEnabled(message.body.enabled, {stickMode: message.body.stickMode, wideStickZone: false});
      return {type: "SET_TOUCH_GAMEPAD_RESULT", body: {}};
    case "SET_VIDEO_MODE": setVideoMode(message.body.mode); return { type: "SET_VIDEO_MODE_RESULT", body: {} };
    case "SET_INPUT_FILTER":
      if (!ownKeys(message.body, ["policy"])) throw new Error("RPG_NATIVE_MESSAGE_INVALID");
      inputFilter.set(message.body.policy); return {type: "SET_INPUT_FILTER_RESULT", body: {}};
    case "SET_INPUT_MAPPING":
      if (!ownKeys(message.body, ["mapping"])) throw new Error("RPG_NATIVE_MESSAGE_INVALID");
      inputFilter.setInputMapping(message.body.mapping); return {type: "SET_INPUT_MAPPING_RESULT", body: {}};
    case "SET_PORT_ROUTING":
      if (!ownKeys(message.body, ["routing"])) throw new Error("RPG_NATIVE_MESSAGE_INVALID");
      inputFilter.setPortRouting(message.body.routing); return {type: "SET_PORT_ROUTING_RESULT", body: {}};
    case "SET_VOLUME": setVolume(message.body.value); return { type: "SET_VOLUME_RESULT", body: {} };
    case "EDITOR_CATEGORIES": return {type: "EDITOR_CATEGORIES_RESULT",
      body: {categories: EDITOR_CATEGORIES.map((category) =>
        ["actors", "skills", "states", "classes"].includes(category.id)
        ? {...category, groups: editorPartyGroups(category.id,
          {skills: "isLearnedSkill", states: "isStateAffected", classes: "currentClass"}[category.id] || null)}
        : {...category})}};
    case "EDITOR_ENTRIES": return {type: "EDITOR_ENTRIES_RESULT", body: editorList(message.body)};
    case "EDITOR_SET": return {type: "EDITOR_SET_RESULT", body: editorSet(message.body)};
    case "EDITOR_SELF_SWITCH_MAPS": return {type: "EDITOR_SELF_SWITCH_MAPS_RESULT", body: editorMapPage(message.body)};
    case "EDITOR_SELF_SWITCH_EVENTS": return {type: "EDITOR_SELF_SWITCH_EVENTS_RESULT", body: await editorEventPage(message.body)};
    case "EDITOR_SELF_SWITCH_SET": return {type: "EDITOR_SELF_SWITCH_SET_RESULT", body: await editorSetSelfSwitch(message.body)};
    case "CLEANUP":
      closed = true;
      restorePluginTextXhr();
      restoreDprCap();
      if (restoreViewport) restoreViewport();
      if (pluginFiles) pluginFiles.close();
      inputFilter.stop();
      if (inputDiagnostics) inputDiagnostics.stop();
      inputDiagnostics = null;
      audioDiagnosticsEnabled = false;
      audioObserver.dispose();
      networkDiagnosticsEnabled = false;
      networkObserver.dispose();
      return { type: "CLEANUP_RESULT", body: {} };
    default: throw new Error("RPG_NATIVE_MESSAGE_INVALID");
    }
  }

  async function receive(message) {
    if (closed || !ownKeys(message, ["body", "launchId", "nonce", "protocolVersion", "requestId", "type"]) ||
      message.protocolVersion !== PROTOCOL_VERSION || message.launchId !== launchId || message.nonce !== nonce ||
      !Number.isSafeInteger(message.requestId) || message.requestId <= lastRequestId ||
      typeof message.type !== "string" || !ownKeys(message.body, Object.keys(message.body || {}).sort()) ||
      controlQueue.length >= MAX_QUEUED_REQUESTS ||
      encoder.encode(JSON.stringify(message)).byteLength > MAX_CONTROL_BYTES) {
      return;
    }
    // A timed-out caller can send another request before the old read completes. Keep accepted
    // controls ordered, reject replays, and allow gaps after a request could not be queued.
    lastRequestId = message.requestId;
    controlQueue.push(message);
    if (requestPending) return;
    requestPending = true;
    try {
      while (!closed && controlQueue.length) {
        const current = controlQueue.shift();
        try {
          const result = await dispatch(current);
          const transfers = [];
          if (result.type === "SAVE_RESULT") transfers.push(result.body.data);
          if (result.type === "SCREENSHOT_RESULT") transfers.push(result.body.data);
          send(current.requestId, result.type, result.body, transfers);
        } catch (error) {
          send(current.requestId, "ERROR", { code: error && error.message || "RPG_NATIVE_RUNTIME_FAILED" });
        }
      }
    } finally {
      requestPending = false;
      if (closed) controlQueue.length = 0;
    }
  }

  function observeFrame() {
    frameCount += 1;
    if (!engineReadySent && nativeSaves && nativeSaves.isReady() && engineRuntimeReady()) {
      engineReadySent = true;
      event("READY", { engine: engine(), engineProfile: profile });
    }
  }

  function requestExit() {
    if (exitRequested) return;
    exitRequested = true;
    void (async () => {
      try {
        const availability = await nativeSaves.availability();
        if (availability.available) {
          const checkpoint = await nativeSaves.capture();
          event("EXIT_REQUESTED", {data: checkpoint.bytes.buffer});
          return;
        }
      } catch (error) { event("ERROR", {code: error.message || "RPG_GAME_SAVE_EXPORT_FAILED"}); }
      event("EXIT_REQUESTED", {});
    })();
  }

  let updateMainDepth = 0;

  function wrapSceneManagerUpdateMain(fn) {
    if (typeof fn !== "function") return fn;
    return function runtimeUpdateMain() {
      updateMainDepth += 1;
      try {
        return fn.apply(this, arguments);
      } finally {
        updateMainDepth -= 1;
        if (updateMainDepth === 0) observeFrame();
      }
    };
  }

  function wrapSceneManagerExit(fn) {
    if (typeof fn !== "function") return fn;
    return function runtimeExit() {
      requestExit();
      return fn.apply(this, arguments);
    };
  }

  function installSceneManagerHook() {
    const manager = global.SceneManager;
    if (sceneManagerHooked || !manager || typeof manager.updateMain !== "function") return;
    let currentUpdateMain = wrapSceneManagerUpdateMain(manager.updateMain);
    const updateDescriptor = Object.getOwnPropertyDescriptor(manager, "updateMain");
    if (!updateDescriptor || updateDescriptor.configurable) {
      Object.defineProperty(manager, "updateMain", {
        configurable: true,
        enumerable: true,
        get() { return currentUpdateMain; },
        set(next) { currentUpdateMain = wrapSceneManagerUpdateMain(next); },
      });
    } else {
      manager.updateMain = currentUpdateMain;
    }
    if (typeof manager.exit === "function") {
      let currentExit = wrapSceneManagerExit(manager.exit);
      const exitDescriptor = Object.getOwnPropertyDescriptor(manager, "exit");
      if (!exitDescriptor || exitDescriptor.configurable) {
        Object.defineProperty(manager, "exit", {
          configurable: true,
          enumerable: true,
          get() { return currentExit; },
          set(next) { currentExit = wrapSceneManagerExit(next); },
        });
      } else {
        manager.exit = currentExit;
      }
    }
    sceneManagerHooked = true;
  }

  function pollForEngine() {
    installSceneManagerHook();
    if (!sceneManagerHooked) global.requestAnimationFrame(pollForEngine);
  }

  function installCanvasTextAlignCompatibility() {
    const prototype = global.CanvasRenderingContext2D && global.CanvasRenderingContext2D.prototype;
    if (!prototype) return;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "textAlign");
    if (!descriptor || !descriptor.configurable || typeof descriptor.get !== "function" ||
      typeof descriptor.set !== "function") return;
    const valid = new Set(["start", "end", "left", "right", "center"]);
    Object.defineProperty(prototype, "textAlign", {
      ...descriptor,
      set: function runtimeTextAlign(value) {
        if (valid.has(value)) descriptor.set.call(this, value);
      },
    });
  }

  function installDprResolutionCap() {
    const MAX_PIXELS = 1920 * 1080;
    const MAX_EDGE = 4096;
    const hadOwn = Object.prototype.hasOwnProperty.call(global, "devicePixelRatio");
    const ownDescriptor = hadOwn ? Object.getOwnPropertyDescriptor(global, "devicePixelRatio") : undefined;
    if (ownDescriptor && ownDescriptor.configurable === false) return () => {};
    let sourceDescriptor = ownDescriptor;
    if (!sourceDescriptor) {
      let cursor = Object.getPrototypeOf(global);
      while (cursor && !sourceDescriptor) {
        sourceDescriptor = Object.getOwnPropertyDescriptor(cursor, "devicePixelRatio");
        cursor = Object.getPrototypeOf(cursor);
      }
    }
    const readReal = () => {
      const value = sourceDescriptor && sourceDescriptor.get
        ? sourceDescriptor.get.call(global)
        : (sourceDescriptor ? sourceDescriptor.value : 1);
      return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 1;
    };
    let installed = false;
    try {
      Object.defineProperty(global, "devicePixelRatio", {
        configurable: true,
        enumerable: ownDescriptor ? Boolean(ownDescriptor.enumerable) : true,
        get() {
          const rawDpr = readReal();
          const cssW = Number.isFinite(global.innerWidth) && global.innerWidth > 0 ? global.innerWidth : 0;
          const cssH = Number.isFinite(global.innerHeight) && global.innerHeight > 0 ? global.innerHeight : 0;
          if (!cssW || !cssH) return rawDpr;
          const rawW = cssW * rawDpr;
          const rawH = cssH * rawDpr;
          const pixels = rawW * rawH;
          const maxDim = Math.max(rawW, rawH);
          const pixelScale = pixels > MAX_PIXELS ? Math.sqrt(MAX_PIXELS / pixels) : 1;
          const edgeScale = maxDim > MAX_EDGE ? MAX_EDGE / maxDim : 1;
          const scale = Math.min(1, pixelScale, edgeScale);
          if (scale >= 1) return rawDpr;
          const effective = rawDpr * scale;
          const nudged = Math.min(rawDpr, effective * (1 + 1e-12));
          const nw = Math.floor(cssW * nudged);
          const nh = Math.floor(cssH * nudged);
          if (nw * nh <= MAX_PIXELS && nw <= MAX_EDGE && nh <= MAX_EDGE &&
            (nw > Math.floor(cssW * effective) || nh > Math.floor(cssH * effective))) {
            return nudged;
          }
          return effective;
        },
      });
      installed = true;
    } catch { /* Non-configurable host window keeps native DPR. */ }
    return () => {
      if (!installed) return;
      installed = false;
      if (hadOwn && ownDescriptor) Object.defineProperty(global, "devicePixelRatio", ownDescriptor);
      else delete global.devicePixelRatio;
    };
  }

  function installViewportFit() {
    const graphics = global.Graphics;
    if (!graphics || typeof graphics._defaultStretchMode !== "function") return;
    const defaultStretchMode = graphics._defaultStretchMode;
    const stretchEnabled = graphics._stretchEnabled;
    const fitViewport = () => true;
    // Use the engine's scaling so canvas, video and pointer coordinates stay aligned.
    graphics._defaultStretchMode = fitViewport;
    if (graphics._canvas) {
      graphics._stretchEnabled = true;
      graphics._updateAllElements();
    }
    restoreViewport = function restoreViewportFit() {
      if (graphics._defaultStretchMode !== fitViewport) return;
      graphics._defaultStretchMode = defaultStretchMode;
      graphics._stretchEnabled = stretchEnabled;
      if (graphics._canvas) graphics._updateAllElements();
    };
  }

  function installDesktopCompatibility(bootPrototype) {
    const isReady = bootPrototype.isReady;
    if (typeof isReady === "function") bootPrototype.isReady = function runtimeBootReady() {
      return Boolean(pluginFiles) && isReady.apply(this, arguments);
    };
    global.StorageManager.localFileDirectoryPath = () => pluginFiles.saveDirectory;
    if (global.DataManager && typeof global.DataManager.isThisGameFile === "function") {
      const isThisGameFile = global.DataManager.isThisGameFile;
      global.DataManager.isThisGameFile = function runtimeIsThisGameFile(savefileId) {
        if (isThisGameFile.apply(this, arguments)) return true;
        const globalInfo = typeof this.loadGlobalInfo === "function" ? this.loadGlobalInfo() : null;
        const savefile = globalInfo && globalInfo[savefileId];
        if (!savefile || typeof savefile !== "object") return false;
        if (savefile.globalId !== undefined && savefile.globalId !== this._globalId) return false;
        return !global.StorageManager || typeof global.StorageManager.exists !== "function" ||
          Boolean(global.StorageManager.exists(savefileId));
      };
    }
  }

  function createPluginPosixPath() {
    const clean = (value) => String(value ?? "").replace(/\\/gu, "/");
    const normalizeSegments = (parts, absolute) => {
      const out = [];
      for (const part of parts) {
        if (!part || part === ".") continue;
        if (part === "..") {
          if (out.length && out[out.length - 1] !== "..") out.pop();
          else if (!absolute) out.push("..");
        } else out.push(part);
      }
      return out;
    };
    const normalize = (raw) => {
      const value = clean(raw);
      if (!value) return ".";
      const absolute = value.startsWith("/");
      const trailing = value.endsWith("/") && value.length > 1;
      const body = normalizeSegments(value.split("/"), absolute).join("/");
      if (!body) return absolute ? "/" : trailing ? "./" : ".";
      return (absolute ? "/" : "") + body + (trailing ? "/" : "");
    };
    const join = (...segments) => {
      const parts = segments.map(clean).filter(Boolean);
      return parts.length ? normalize(parts.join("/")) : ".";
    };
    const resolve = (...segments) => {
      let resolved = "";
      for (let i = segments.length - 1; i >= 0; i--) {
        const part = clean(segments[i]);
        if (!part) continue;
        resolved = resolved ? `${part}/${resolved}` : part;
        if (part.startsWith("/")) break;
      }
      const absolute = resolved.startsWith("/");
      const body = normalizeSegments(resolved.split("/"), absolute).join("/");
      return absolute ? `/${body}` : `/${body}`;
    };
    const dirname = (raw) => {
      const value = clean(raw).replace(/\/+$/u, "");
      if (!value) return raw && clean(raw).startsWith("/") ? "/" : ".";
      const index = value.lastIndexOf("/");
      if (index < 0) return ".";
      return index === 0 ? "/" : value.slice(0, index);
    };
    const basename = (raw, ext) => {
      const value = clean(raw).replace(/\/+$/u, "");
      const base = value.slice(value.lastIndexOf("/") + 1);
      return ext && base.endsWith(ext) ? base.slice(0, -ext.length) : base;
    };
    const extname = (raw) => {
      const base = basename(raw);
      const index = base.lastIndexOf(".");
      return index <= 0 ? "" : base.slice(index);
    };
    const isAbsolute = (raw) => clean(raw).startsWith("/");
    const relative = (from, to) => {
      const a = resolve(from).split("/").filter(Boolean);
      const b = resolve(to).split("/").filter(Boolean);
      let common = 0;
      while (common < a.length && common < b.length && a[common] === b[common]) common++;
      return [...Array(a.length - common).fill(".."), ...b.slice(common)].join("/");
    };
    const parse = (raw) => {
      const value = clean(raw), root = value.startsWith("/") ? "/" : "";
      const dir = dirname(value), base = basename(value), ext = extname(base);
      return {root, dir: dir === "." && !value.includes("/") ? "" : dir, base, ext, name: ext ? base.slice(0, -ext.length) : base};
    };
    const format = (obj) => {
      if (!obj || typeof obj !== "object") return "";
      const dir = obj.dir || obj.root || "";
      const base = obj.base || `${obj.name || ""}${obj.ext || ""}`;
      if (!dir) return base;
      return dir === obj.root ? `${dir}${base}` : `${dir}/${base}`;
    };
    const posix = {sep: "/", delimiter: ":", normalize, join, resolve, dirname, basename, extname, isAbsolute, relative, parse, format};
    posix.posix = posix;
    return Object.freeze(posix);
  }

  function installPluginModules() {
    const os = Object.freeze({EOL: "\n"});
    const posixPath = createPluginPosixPath();
    const PluginBuffer = createPluginBuffer();
    const bufferModule = Object.freeze({Buffer: PluginBuffer});
    if (typeof global.Buffer === "undefined") {
      global.Buffer = PluginBuffer;
    }
    const writes = new Set(["mkdirSync", "writeFileSync", "unlinkSync"]);
    const MAX_EPHEMERAL_FILES = 32;
    const MAX_EPHEMERAL_BYTES = 4 * 1024 * 1024;
    const ephemeralFiles = new Map();
    const openDescriptors = new Map();
    let nextFd = 100;
    function ephemeralTotalBytes() {
      let total = 0;
      for (const bytes of ephemeralFiles.values()) total += bytes.byteLength;
      return total;
    }
    function openSync(path, flags = "r") {
      if (!pluginFiles) throw new Error("RPG_PLUGIN_FILES_NOT_READY");
      const target = String(path ?? "");
      const mode = String(flags ?? "r");
      const writable = /[wa+]/u.test(mode);
      let data = new Uint8Array(0);
      if (!writable || mode.startsWith("a") || mode.startsWith("r+")) {
        if (ephemeralFiles.has(target)) data = new Uint8Array(ephemeralFiles.get(target));
        else {
          try {
            const raw = pluginFiles.fs.readFileSync(target);
            data = raw instanceof Uint8Array ? new Uint8Array(raw) : encoder.encode(String(raw));
          } catch (error) {
            if (!writable) throw error;
          }
        }
      }
      const fd = nextFd++;
      openDescriptors.set(fd, {
        path: target,
        writable,
        data,
        position: mode.startsWith("a") ? data.byteLength : 0,
      });
      return fd;
    }
    function readSync(fd, buffer, offset = 0, length = 0, position = null) {
      const desc = openDescriptors.get(fd);
      if (!desc) throw new Error("EBADF");
      const pos = position === null || position === undefined ? desc.position : Number(position);
      const count = Math.max(0, Math.min(Number(length) || 0, desc.data.byteLength - pos, buffer.byteLength - offset));
      if (count > 0) {
        new Uint8Array(buffer.buffer, buffer.byteOffset + offset, count).set(desc.data.subarray(pos, pos + count));
      }
      if (position === null || position === undefined) desc.position = pos + count;
      return count;
    }
    function writeSync(fd, data, offsetOrPos, lengthOrEnc, positionOrNull) {
      const desc = openDescriptors.get(fd);
      if (!desc || !desc.writable) throw new Error("EBADF");
      let chunk, pos;
      if (typeof data === "string") {
        const enc = typeof lengthOrEnc === "string" ? lengthOrEnc : "utf8";
        chunk = PluginBuffer.from(data, enc);
        pos = typeof offsetOrPos === "number" ? offsetOrPos : desc.position;
      } else if (ArrayBuffer.isView(data)) {
        const off = typeof offsetOrPos === "number" ? offsetOrPos : 0;
        const len = typeof lengthOrEnc === "number" ? lengthOrEnc : data.byteLength - off;
        chunk = new Uint8Array(data.buffer, data.byteOffset + off, Math.max(0, Math.min(len, data.byteLength - off)));
        pos = typeof positionOrNull === "number" ? positionOrNull : desc.position;
      } else {
        throw new TypeError("Invalid writeSync buffer");
      }
      const end = pos + chunk.byteLength;
      if (end > MAX_EPHEMERAL_BYTES) throw new Error("RPG_PLUGIN_FILES_TOO_LARGE");
      if (end > desc.data.byteLength) {
        const grown = new Uint8Array(end);
        grown.set(desc.data);
        desc.data = grown;
      }
      desc.data.set(chunk, pos);
      desc.position = end;
      return chunk.byteLength;
    }
    function closeSync(fd) {
      const desc = openDescriptors.get(fd);
      if (!desc) return;
      openDescriptors.delete(fd);
      if (!desc.writable) return;
      if (profile === "RPGMV") {
        try {
          pluginFiles.fs.writeFileSync(desc.path, desc.data);
          return;
        } catch {
          // Non-save writes stay in bounded per-run ephemeral memory only.
        }
      }
      const prev = ephemeralFiles.get(desc.path)?.byteLength ?? 0;
      if ((ephemeralFiles.size >= MAX_EPHEMERAL_FILES && !ephemeralFiles.has(desc.path)) ||
        ephemeralTotalBytes() - prev + desc.data.byteLength > MAX_EPHEMERAL_BYTES) {
        return;
      }
      ephemeralFiles.set(desc.path, desc.data);
    }
    const fs = Object.freeze({...Object.fromEntries(["existsSync", "readdirSync", "readFileSync", ...writes]
      .map(name => [name, (...args) => {
        if (!pluginFiles) throw new Error("RPG_PLUGIN_FILES_NOT_READY");
        if (writes.has(name) && profile !== "RPGMV") throw new Error("RPG_PLUGIN_FILE_READ_ONLY");
        return pluginFiles.fs[name](...args);
      }])), readFile: readPluginFile, openSync, readSync, writeSync, closeSync});
    global.require = function requirePluginModule(name) {
      if (name === "os") return os;
      if (name === "path" || name === "path/posix") return posixPath;
      if (name === "buffer") return bufferModule;
      if (name !== "fs") throw new Error("RPG_PLUGIN_MODULE_UNSUPPORTED");
      return fs;
    };
  }

  function isDesktopOnlyPluginBootError(errorEvent) {
    if (engineReadySent || !errorEvent) return false;
    const filename = typeof errorEvent.filename === "string" ? errorEvent.filename : "";
    if (!/\/js\/plugins\/.+\.js(?:[?#]|$)/iu.test(filename)) return false;
    const err = errorEvent.error;
    const msg = String(err && err.message || errorEvent.message || "");
    if (msg === "RPG_PLUGIN_MODULE_UNSUPPORTED") return true;
    const isRef = err instanceof Error && err.name === "ReferenceError" || /\bReferenceError\b/u.test(msg);
    return isRef && /\b(?:process|nw)\b.*not defined/iu.test(msg);
  }

  function installDesktopPluginErrorIsolation() {
    global.addEventListener("error", (errorEvent) => {
      if (!isDesktopOnlyPluginBootError(errorEvent)) return;
      errorEvent.stopImmediatePropagation();
    }, true);
  }

  function readPluginFile(path, options, callback) {
    if (typeof options === "function") { callback = options; options = undefined; }
    if (typeof callback !== "function") throw new TypeError("RPG_PLUGIN_CALLBACK_REQUIRED");
    const operation = (async () => {
      await Promise.resolve();
      let data;
      try {
        const deadline = performance.now() + 30000;
        while (!pluginFiles) {
          if (closed) throw new Error("RPG_NATIVE_CHANNEL_CLOSED");
          if (performance.now() >= deadline) throw new Error("RPG_NATIVE_BOOTSTRAP_TIMEOUT");
          await new Promise(resolve => global.setTimeout(resolve, 10));
        }
        data = pluginFiles.fs.readFileSync(path, options);
      }
      catch (error) { callback(error); return; }
      callback(null, data);
    })();
    pluginReads.add(operation);
    void operation.finally(() => pluginReads.delete(operation))
      .catch(error => event("ERROR", {code: error.message || "RPG_PLUGIN_READ_FAILED"}));
  }

  async function waitForNativeStorage() {
    const deadline = performance.now() + 30000;
    while (!nativeSaves) {
      if (closed) throw new Error("RPG_NATIVE_CHANNEL_CLOSED");
      if (performance.now() >= deadline) throw new Error("RPG_NATIVE_BOOTSTRAP_TIMEOUT");
      await new Promise(resolve => global.setTimeout(resolve, 10));
    }
    await nativeSaves.initialize();
    while (pluginReads.size) await Promise.all([...pluginReads]);
  }

  installCanvasTextAlignCompatibility();
  const restoreDprCap = installDprResolutionCap();
  installDesktopPluginErrorIsolation();
  installPluginModules();
  const restorePluginTextXhr = installRpgPluginTextXhr(global, global.location.href, () => pluginFiles);
  // Install after plugins have wrapped Boot.start, before the game's window.onload runs it.
  global.addEventListener("load", function prepareEngine(loadEvent) {
    if (loadEvent.target !== global.document) return;
    installViewportFit();
    const prototype = global.Scene_Boot && global.Scene_Boot.prototype;
    if (!prototype || typeof prototype.start !== "function") return;
    if (global.Utils && global.Utils.RPGMAKER_NAME === "MV") installDesktopCompatibility(prototype);
    const manager = global.SceneManager;
    if (!manager || typeof manager.run !== "function") return;
    const run = manager.run;
    manager.run = function runtimeStart() {
      const args = arguments, owner = this;
      void waitForNativeStorage().then(() => {
        if (closed) return;
        if (translationDict && !restoreTranslationOverlay) {
          restoreTranslationOverlay = installRpgTranslationOverlay(global, translationDict);
        }
        run.apply(owner, args);
      }).catch(error => event("ERROR", {code: error.message || "RPG_GAME_SAVE_IMPORT_FAILED"}));
    };
  }, true);
  global.addEventListener("pagehide", () => {
    closed = true;
    restorePluginTextXhr();
    restoreDprCap();
    if (restoreTranslationOverlay) restoreTranslationOverlay();
    if (restoreViewport) restoreViewport();
  }, {once: true});

  global.addEventListener("message", function connect(eventMessage) {
    const message = eventMessage.data;
    if (eventMessage.source !== global.parent || !ownKeys(message, ["launchId", "nonce", "parentOrigin", "pluginFiles", "profile", "protocolVersion", "saves", "type"], ["overlayRoot", "translationOverlay"]) ||
      message.type !== "RPG_RUNTIME_NATIVE_CONNECT" || message.protocolVersion !== PROTOCOL_VERSION ||
      typeof message.launchId !== "string" || typeof message.nonce !== "string" ||
      typeof message.parentOrigin !== "string" || eventMessage.origin !== message.parentOrigin ||
      (message.profile !== "RPGMV" && message.profile !== "RPGMZ") ||
      (message.overlayRoot !== undefined && (typeof message.overlayRoot !== "string" || !message.overlayRoot)) ||
      eventMessage.ports.length !== 1 || port) {
      return;
    }
    eventMessage.stopImmediatePropagation();
    launchId = message.launchId;
    nonce = message.nonce;
    parentOrigin = message.parentOrigin;
    profile = message.profile;
    port = eventMessage.ports[0];
    port.onmessage = (portEvent) => { void receive(portEvent.data); };
    port.start();
    try { pluginFiles = createRpgPluginFiles(global.location.href, message.pluginFiles); }
    catch (error) { event("ERROR", {code: error.message}); return; }
    try { translationDict = parseRpgTranslationOverlay(message.translationOverlay); }
    catch (error) { event("ERROR", {code: error.message}); return; }
    try {nativeSaves = createRpgWebSaves(global, profile, message.saves, profile === "RPGMV" ? pluginFiles : null, message.overlayRoot ?? null);}
    catch (error) {event("ERROR", {code: error.message}); return;}
    pollForEngine();
  }, true);

  global.parent.postMessage({ type: "RPG_RUNTIME_NATIVE_BRIDGE_READY", protocolVersion: PROTOCOL_VERSION }, "*");
  global.__RPG_RUNTIME_NATIVE_BRIDGE__ = Object.freeze({ protocolVersion: PROTOCOL_VERSION });
}
