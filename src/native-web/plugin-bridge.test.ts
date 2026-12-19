import {expect, it, vi} from "vitest";
import {decodeRpgCheckpoint} from "../checkpoint.js";
import {nativeGameFixture} from "../../tests/native-game-save-fixture.js";

it.each(["MV", "MZ"] as const)("%s completes callback CSV reads requested before connection before engine boot", async engine => {
  const game = nativeGameFixture(engine, null, {
    pluginFiles: [{path: "csv/Menu.csv", data: new TextEncoder().encode("title\t开始游戏").buffer}],
    beforeConnect: `var csvResult = null, callbackBeforeReturn = false, returned = false;
      require('fs').readFile('./csv/Menu.csv', 'utf8', (error, data) => {
        if (error) throw error;
        callbackBeforeReturn = !returned; csvResult = data; trace.push('csv');
      });
      returned = true;`,
  });
  await game.boot();
  expect(game.read("csvResult")).toBe("title\t开始游戏");
  expect(game.read("callbackBeforeReturn")).toBe(false);
  expect(game.read("trace")).toEqual(["csv", "boot"]);
  expect(game.read("typeof process")).toBe("undefined");
  await game.request("CLEANUP");
});

it("returns callback read errors without exposing external paths or turning failed reads into empty files", async () => {
  const game = nativeGameFixture("MZ"); await game.boot();
  game.read(`var readErrors = [], readReturned = false;
    require('fs').readFile('csv/missing.csv', (error, data) => readErrors.push([error.message, data, readReturned]));
    require('fs').readFile('../csv/private.csv', 'utf8', error => readErrors.push([error.message]));
    readReturned = true;`);
  await vi.waitFor(() => expect(game.read("readErrors.length")).toBe(2));
  expect(game.read("readErrors")).toEqual([
    ["RPG_PLUGIN_FILE_NOT_FOUND", undefined, true], ["RPG_PLUGIN_PATH_INVALID"],
  ]);
  await game.request("CLEANUP");
});

it("reports plugin CSV callback exceptions through the runtime error channel", async () => {
  const game = nativeGameFixture("MZ", null, {
    pluginFiles: [{path: "csv/Menu.csv", data: new TextEncoder().encode("invalid CSV").buffer}],
    beforeConnect: `require('fs').readFile('csv/Menu.csv', 'utf8', () => {throw new Error('CSV_PARSE_FAILED');});`,
  });
  await vi.waitFor(() => expect(game.replies).toContainEqual(expect.objectContaining({
    type: "ERROR", body: {code: "CSV_PARSE_FAILED"},
  })));
  await game.request("CLEANUP");
});

it.each(["MV", "MZ"] as const)("%s lets directory-reporting plugins format portable text before boot", async engine => {
  const game = nativeGameFixture(engine);
  game.read("var reportEol = require('os').EOL");
  await game.boot();
  game.read("var report = ['Plugins', ...require('fs').readdirSync('./js/plugins/')].join(reportEol)");
  expect(game.read("report + reportEol + 'Ready'")).toBe("Plugins\nReady");
  expect(game.read("typeof process")).toBe("undefined");
  await game.request("CLEANUP");
});

it.each(["MV", "MZ"] as const)("%s lets a plugin capture fs before window load without enabling a Node process", async engine => {
  const game = nativeGameFixture(engine);
  expect(game.read("typeof require")).toBe("function");
  game.read("var pluginFs = require('fs')");
  expect(game.read("typeof process")).toBe("undefined");
  await game.boot();
  expect(game.read("pluginFs.readdirSync('./js/plugins/data/')")).toEqual([]);
  expect(() => game.read("require('child_process')")).toThrow("RPG_PLUGIN_MODULE_UNSUPPORTED");
  if (engine === "MZ") {
    expect(() => game.read("pluginFs.writeFileSync('save/common.rpgsave', '{}')")).toThrow("RPG_PLUGIN_FILE_READ_ONLY");
  }
  await game.request("CLEANUP");
});

it("restores every native slot and shared plugin file before a caching plugin boots in a fresh instance", async () => {
  const first = nativeGameFixture("MV"); await first.boot();
  expect(first.read("require('fs').existsSync('save/common.rpgsave')")).toBe(false);
  expect((await first.request("STATUS")).body.availability).toMatchObject({available: false, blocker: "NO_SAVE"});
  first.read(`DataManager.saveGame(1); DataManager.saveGame(2);
    require('fs').writeFileSync('save/common.rpgsave', '{"unlocked":true}');`);
  const exported = await first.request("SAVE");
  expect(exported.type).toBe("SAVE_RESULT");
  const bundle = await decodeRpgCheckpoint(new Uint8Array(exported.body.data as ArrayBuffer), "RPGMV");
  expect(bundle.entries.map(entry => entry.key).sort()).toEqual(["RPG File1", "RPG File2", "RPG Global", "save/common.rpgsave"]);
  const second = nativeGameFixture("MV", bundle); await second.boot();
  // The plugin caches its index during boot, exactly as in the reported failure.
  expect(second.read("DataManager._globalInfoCache[1]")).toEqual({title: "Native fixture"});
  expect(second.read("DataManager._globalInfoCache[2]")).toEqual({title: "Native fixture"});
  expect(second.read("trace")).toEqual(["boot"]);
  expect(second.read("SceneManager._scene.name")).toBe("title");
  expect(second.read("DataManager.loadGame(2)")).toEqual({position: 42});
  expect(second.read("require('fs').readFileSync('save/common.rpgsave','utf8')")).toBe('{"unlocked":true}');
  expect((await second.request("STATUS")).body.availability).toMatchObject({available: false, blocker: "UNCHANGED"});
  await first.request("CLEANUP"); await second.request("CLEANUP");
});

it("accepts MV saves whose global title was customized by a save-window plugin in the isolated run", async () => {
  const game = nativeGameFixture("MV", null, {
    beforeConnect: `
      var $dataSystem = {gameTitle: "Main Game Title"};
      DataManager._globalId = "RPGMV";
      StorageManager.exists = slot => localStorage.getItem("RPG File" + slot) !== null;
      DataManager.isThisGameFile = function(id) {
        var info = this.loadGlobalInfo();
        var item = info && info[id];
        return Boolean(item && item.globalId === this._globalId && item.title === $dataSystem.gameTitle);
      };
      DataManager.saveGame = function(slot) {
        localStorage.setItem("RPG File" + slot, JSON.stringify({position: 99}));
        var info = this.loadGlobalInfo();
        info[slot] = {globalId: "RPGMV", title: "Chapter 1"};
        localStorage.setItem("RPG Global", JSON.stringify(info));
        return true;
      };
    `,
  });
  await game.boot();
  game.read("DataManager.saveGame(1)");
  expect(game.read("DataManager.isThisGameFile(1)")).toBe(true);
  expect(game.read("DataManager.isThisGameFile(2)")).toBe(false);
  game.read(`
    var info = DataManager.loadGlobalInfo();
    info[3] = {globalId: "OTHER", title: "Chapter 1"};
    localStorage.setItem("RPG File3", "{}");
    info[4] = {globalId: "RPGMV", title: "Missing payload"};
    localStorage.setItem("RPG Global", JSON.stringify(info));
  `);
  expect(game.read("DataManager.isThisGameFile(3)")).toBe(false);
  expect(game.read("DataManager.isThisGameFile(4)")).toBe(false);
  await game.request("CLEANUP");
});

it("waits for asynchronous MZ storage import before starting the engine, retaining all native encodings", async () => {
  const bytes = new TextEncoder().encode('native compressed bytes \u0000\u00ff');
  const game = nativeGameFixture("MZ", {engine: "RPGMZ", entries: [
    {store: "LOCALFORAGE", key: "rmmzsave.1.global", mediaType: "application/octet-stream", data: bytes},
    {store: "LOCALFORAGE", key: "rmmzsave.1.file1", mediaType: "application/octet-stream", data: bytes},
    {store: "LOCALFORAGE", key: "rmmzsave.1.file2", mediaType: "application/octet-stream", data: bytes},
  ]});
  game.read("var finishImport; blockImport = new Promise(resolve => {finishImport = resolve;})");
  const booting = game.boot(); await new Promise(resolve => setTimeout(resolve, 10));
  expect(game.read("trace")).toEqual([]);
  game.read("finishImport()"); await booting;
  expect(game.read("forage.size")).toBe(3);
  expect(game.read("trace")).toEqual(["boot"]);
  game.read("forage.set('rmmzsave.1.file2','updated'); forage.set('rmmzsave.test','temporary')");
  const saved = await game.request("SAVE");
  const bundle = await decodeRpgCheckpoint(new Uint8Array(saved.body.data as ArrayBuffer), "RPGMZ");
  expect(bundle.entries.map(entry => entry.key)).not.toContain("rmmzsave.test");
  expect(new TextDecoder().decode(bundle.entries.find(entry => entry.key.endsWith('file1'))!.data)).toBe('native compressed bytes \u0000\u00ff');
  expect(game.read("trace")).not.toContain("load");
  await game.request("CLEANUP");
});

it("confirms only the acknowledged native export and includes unsynchronized data in a native exit", async () => {
  const game = nativeGameFixture("MV"); await game.boot();
  game.read("DataManager.saveGame(1)");
  const exported = await game.request("SAVE");
  const bundle = await decodeRpgCheckpoint(new Uint8Array(exported.body.data as ArrayBuffer), "RPGMV");
  game.read("DataManager.saveGame(2)");
  await game.request("ACKNOWLEDGE_SAVE", {bundle});
  expect((await game.request("STATUS")).body.availability).toMatchObject({available: true});
  game.read("SceneManager.exit(); SceneManager.exit()");
  await vi.waitFor(() => expect(game.replies.filter(reply => reply.type === "EXIT_REQUESTED")).toHaveLength(1));
  const exits = game.replies.filter(reply => reply.type === "EXIT_REQUESTED");
  expect(exits).toHaveLength(1);
  const final = await decodeRpgCheckpoint(new Uint8Array(exits[0].body.data as ArrayBuffer), "RPGMV");
  expect(final.entries.some(entry => entry.key === 'RPG File2')).toBe(true);
  await game.request("CLEANUP");
});

it("recognizes native progress through the engine's actual storage keys without changing plugin metadata", async () => {
  const game = nativeGameFixture("MV"); await game.boot();
  game.read(`StorageManager.webStorageKey = id => 'project-slot-' + id;
    localStorage.setItem(StorageManager.webStorageKey(1),'native progress');`);
  const status = await game.request("STATUS");
  expect(status.body.availability).toMatchObject({available: true, save: {dataKind: "PROGRESS"}});
  expect((await game.request("SAVE")).body.screenshot).toBeNull();
  await game.request("CLEANUP");
});

it.each(["MV", "MZ"] as const)("%s replaces the isolated native directory when restoring within the same run", async engine => {
  const store = engine === "MV" ? "LOCAL_STORAGE" : "LOCALFORAGE";
  const key = engine === "MV" ? "RPG File1" : "rmmzsave.1.file1";
  const game = nativeGameFixture(engine, {engine: engine === "MV" ? "RPGMV" : "RPGMZ", entries: [
    {store, key, mediaType: "application/octet-stream", data: new TextEncoder().encode("native slot 1")},
  ]}, {local: {"RPG File2": "later slot"}, forage: {"rmmzsave.1.file2": "later slot"}});
  await game.boot();
  expect(game.read("({local: [...local.keys()], forage: [...forage.keys()]})")).toMatchObject(engine === "MV"
    ? {local: [key]} : {local: [], forage: [key]});
  expect((await game.request("STATUS")).body.availability).toMatchObject({available: false, blocker: "UNCHANGED"});
  await game.request("CLEANUP");
});

it("retains the current run's native data on a reload without a restore descriptor", async () => {
  const game = nativeGameFixture("MV", null, {local: {"RPG File1": "native slot 1"}});
  await game.boot();
  expect(game.read("localStorage.getItem('RPG File1')")).toBe("native slot 1");
  expect((await game.request("STATUS")).body.availability).toMatchObject({available: true});
  await game.request("CLEANUP");
});

it.each(["MV", "MZ"] as const)("%s provides pure POSIX path helpers without exposing Node process", async engine => {
  const game = nativeGameFixture(engine);
  expect(game.read("typeof process")).toBe("undefined");
  expect(game.read("require('path') === require('path/posix')")).toBe(true);
  expect(game.read("require('path').join('audio', 'se', '../bgm/theme.ogg')")).toBe("audio/bgm/theme.ogg");
  expect(game.read("require('path').dirname('data/Map001.json')")).toBe("data");
  expect(game.read("require('path').basename('data/Map001.json', '.json')")).toBe("Map001");
  expect(game.read("require('path').extname('data/Map001.json')")).toBe(".json");
  expect(game.read("require('path').sep")).toBe("/");
  await game.boot();
  await game.request("CLEANUP");
});

it("isolates pre-boot desktop-only plugin errors while propagating non-plugin errors", async () => {
  const game = nativeGameFixture("MZ");
  game.read(`
    var seen = [];
    window.addEventListener("error", e => seen.push(e.filename + ":" + (e.error && e.error.message)));
    window.dispatchEvent({
      type: "error",
      filename: "https://game.test/run/1/js/plugins/Text2Frame.js",
      error: new ReferenceError("process is not defined"),
    });
    window.dispatchEvent({
      type: "error",
      filename: "https://game.test/run/1/js/plugins/SceneCustomMenuEditor.js",
      error: new ReferenceError("nw is not defined"),
    });
    window.dispatchEvent({
      type: "error",
      filename: "https://game.test/run/1/js/plugins/Tool.js",
      error: new Error("RPG_PLUGIN_MODULE_UNSUPPORTED"),
    });
    window.dispatchEvent({
      type: "error",
      filename: "https://game.test/run/1/js/rmmz_core.js",
      error: new ReferenceError("process is not defined"),
    });
    window.dispatchEvent({
      type: "error",
      filename: "https://game.test/run/1/js/plugins/Broken.js",
      error: new TypeError("cannot read x"),
    });
  `);
  expect(game.read("seen")).toEqual([
    "https://game.test/run/1/js/rmmz_core.js:process is not defined",
    "https://game.test/run/1/js/plugins/Broken.js:cannot read x",
  ]);
  await game.boot();
  await game.request("CLEANUP");
});

it("keeps observing frames and emitting READY when a plugin replaces SceneManager.updateMain", async () => {
  const game = nativeGameFixture("MV");
  // Boot hooks SceneManager.updateMain once; simulate a high-Hz plugin replacing it wholesale.
  await game.boot();
  const before = (await game.request("STATUS")).body.frameCount as number;
  game.read(`
    var customRan = 0;
    SceneManager.updateMain = function() { customRan += 1; };
    SceneManager.updateMain();
    SceneManager.updateMain();
  `);
  expect(game.read("customRan")).toBe(2);
  expect((await game.request("STATUS")).body.frameCount).toBe(before + 2);
  // Also ensure chained overrides only count one frame per outer updateMain call.
  game.read(`
    var prev = SceneManager.updateMain;
    SceneManager.updateMain = function() { return prev.apply(this, arguments); };
    SceneManager.updateMain();
  `);
  expect((await game.request("STATUS")).body.frameCount).toBe(before + 3);
  await game.request("CLEANUP");
});

it.each(["MV", "MZ"] as const)("%s provides global Buffer and require('buffer') without exposing Node process", async engine => {
  const game = nativeGameFixture(engine);
  expect(game.read("typeof process")).toBe("undefined");
  expect(game.read("typeof Buffer")).toBe("function");
  expect(game.read("require('buffer').Buffer === Buffer")).toBe(true);
  expect(game.read("Buffer.from('aGVsbG8=', 'base64').toString('utf8')")).toBe("hello");
  expect(game.read("new Buffer('5rWL6K+V', 'base64').toString('utf8')")).toBe("测试");
  await game.boot();
  game.read(`
    var fs = require('fs');
    var fd = fs.openSync('ephemeral-marker', 'w');
    fs.writeSync(fd, Buffer.from('ok', 'utf8'));
    fs.closeSync(fd);
    var rfd = fs.openSync('ephemeral-marker', 'r');
    var out = Buffer.alloc(2);
    var readBytes = fs.readSync(rfd, out, 0, 2, 0);
    fs.closeSync(rfd);
    var ephemeralResult = readBytes + ':' + out.toString('utf8');
  `);
  expect(game.read("ephemeralResult")).toBe("2:ok");
  await game.request("CLEANUP");
});
