# Provider Module V1

Hosts integrate the generated Provider Bundle, not an engine registry or the legacy adapter API. A Bundle exports
one `client.mjs` with this closed interface:

```ts
export const providerId = "retrom-runtime";
export const providerVersion = "0.16.0";
export const providerApiVersion = 1;
export async function createRuntime(
  value: unknown,
  host: RuntimeHostV1,
): Promise<PlayerRuntimeV1>;
export async function reclaimContentCache(
  request: ContentCacheReclaimRequestV1,
): Promise<ContentCacheReclaimResultV1>;
```

The host validates a Launch Envelope V1, verifies the module URL and SHA-256 against the active Bundle, imports
the module, checks the exported identity and calls `createRuntime`. It only consumes `PlayerRuntimeV1`; it never
chooses EasyRPG, mkxp, native Web or another implementation. The Provider validates the stable `providerId` plus
`targetId`, current resources, private Target options, optional restore input before mounting.

`reclaimContentCache({targetBytes, signal?})` is independent of a player instance. A Host can call it after an
actual browser-storage quota failure, including while persisting a final snapshot after `exit()`. It only
reclaims idle, reconstructible Content I/O objects in the runtime's own cache namespace; it never visits game
saves, Host drafts or unrelated caches. `targetBytes` is a reclamation target: removing a whole cache object can
exceed it. The result reports logical committed bytes and removed objects, not a guarantee that the browser has
already credited physical quota. Active content leases prevent deletion. The same verified module identity and
SHA-256 validation apply; the Host does not create a runtime, frame or Wasm instance for recovery. Failure remains
an error and must not be reported as durable save success. See [Content I/O](content-io.md) for recovery bounds.

[`src/providers/retrom-runtime/catalog.ts`](../src/providers/retrom-runtime/catalog.ts) and the [EmulatorJS catalog](../src/providers/emulatorjs/catalog.ts) own their Provider's Target declarations. The generated [support catalog](supported-platforms-and-cores.md) lists their current Targets and product bindings.
The generated declaration provides current capabilities, checkpoint `writeFormat/readFormats/maxBytes/semantics`, resource
kinds, runtime files and a constrained closed `targetOptionsSchema`. The Provider Module uses that schema to
exact-validate options before mounting; it has no
`optionsKind` discriminator. A Host dispatcher only needs generic JSON safety, depth and size limits and must not
copy these Target-specific properties. `provider-sources.json` records only pinned upstream Release/build sources;
it cannot declare a Target or host binding. Product play and review previews use the same ordinary controls.
There are no production proof gates, fixture variables, validation probes, or expected-position Target options.
Strict input, visual and restored-position assertions belong to development acceptance through real game fixtures.

The package root exports the same Provider entry and public ABI types. The runtime configuration module constructs typed game rules and resource plans before Provider creation; the browser still exposes one createRuntime entry. The Provider creates minimal, typed parameters
for the selected core directly. One controller owns state, progress, serialized operations, cancellation and cleanup;
the Host separately owns the page, frame and authorization session. The public state is CREATED, MOUNTING, RUNNING,
PAUSED, CHECKPOINTING, EXITING, EXITED or FAILED. Exit preempts pending controls and checkpoints; cancellation is
checked after each asynchronous startup boundary and a late core is cleaned without returning to RUNNING.

Startup separates transport inactivity from engine initialization. Each observed XHR/fetch has a 30-second
idle deadline, renewed only by increasing received bytes, including unknown-length responses. Active transfers
suspend the engine deadline; after the last transfer, initialization receives its own 30 seconds (120 seconds
for the existing DOS/Supermodel restore path). A stalled parallel request still fails even while another downloads.
Cancellation aborts pending transports and clears timers. HTTP responses retain upstream fallback semantics.
The Provider reports `PLAYER_RESOURCE_IDLE_TIMEOUT`, `PLAYER_RESOURCE_NETWORK_FAILED`,
`PLAYER_CORE_INITIALIZATION_TIMEOUT`, `PLAYER_RUNTIME_INITIALIZATION_FAILED` or `PLAYER_RUNTIME_CSP_BLOCKED`
through the ordinary FAILED state. Module V1 reports FATAL_ERROR with a structured failure: stable code, STARTUP/PLAYING phase,
CONTENT/NETWORK/STORAGE/SECURITY/CORE/CONFIGURATION category, retryable and diagnostics. Only known
temporary network errors are retryable. Native causes are copied before cleanup, stripped of URLs, paths and
credentials, and bounded to eight entries of 500 characters. Content I/O length, checksum and immutable-identity
mismatches are CONTENT failures and are not automatically retried. A managed on-demand read that loses the network does not fail the runtime: it waits and retries,
and the Provider emits `CONTENT_NETWORK` with `WAITING`, then `RESTORED` when every waiting read has succeeded (see
[Content I/O network waits](content-io.md#network-waits)). Hosts may show a reconnecting notice; the runtime keeps running. Hosts retain the failure and return navigation
after teardown; they never classify errors by parsing native messages. Mount completion removes transport
wrappers and deadlines; frame error, rejection and CSP listeners survive until exit to observe gameplay failures.
The browser's message-only Resize Observer deferred-delivery notification does not terminate the runtime;
it remains observable by browser diagnostics. Script exceptions, Wasm traps and unhandled rejections still fail.

EmulatorJS launches collect bounded native output with RetroArch logging enabled independently of the EmulatorJS debug console. The same diagnostic buffer is used by MAME Current and preserves required-member and fatal messages through subsequent progress output. Copyright banners, ordinary notices and recoverable fallbacks are excluded. Fatal events retain sanitized core reasons and runtime traces after teardown; host presentation should show the failure category and `CORE` evidence, keeping `RUNTIME` traces in diagnostics. Collection does not change DAT acceptance, core bytes, game files, or checkpoint identity.

EasyRPG requires an explicit startup cancellation signal. Its factory/script errors and enforced eval CSP
violations fail mounting immediately instead of leaving a pending factory promise. Browser release builds use
Emscripten `DYNAMIC_EXECUTION=0`; the maintained core's release verifier rejects dynamic JavaScript execution.
Product CSP continues to allow Wasm compilation without enabling JavaScript `unsafe-eval`.

Only Provider creation validates the external Envelope and Host against the Provider declaration. There is no
public precheck call or repeated internal Envelope/config validation. File downloads, decoded checkpoints and
cross-origin messages retain their own trust-boundary validation.

Content sources are also host-independent. Directory-oriented adapters consume
`FILE_TREE`; mkxp consumes `SEEKABLE_BLOB`; native Web projects retain
their isolated entry model. A seekable blob supplies a URL, size, diagnostic
digest and `rangeRequired: true`. In default ON_DEMAND mode, mkxp registers that URL in
WasmFS and passes only a virtual path to the core—it does not turn the project
or RTP archives into JavaScript `Blob`s or download them before the first
frame. Its pinned fork rejects a missing Range contract, a non-206 response,
an inexact `Content-Range`, and response-length drift instead of silently
falling back to a whole-file request. Core JS/Wasm and bridge assets still use
full-byte validation, while their immutable URLs use the browser cache.

EasyRPG and mkxp declare optional `rtp` inputs for hosts that supply external resources. The Provider does not
install packs, discover a host's installations, or choose them automatically. A host that uses self-contained
projects omits these inputs; EasyRPG receives no RTP root and mkxp receives no RTP archives. This optional
runtime resource contract does not require a host application to expose pack management.

EasyRPG receives the project and any supplied RTP as `FILE_TREE` roots. The project wins when it contains a
resource; only a missing resource that the game actually opens is fetched from the RTP root. ONS keeps ordinary
scripts and images on the same file-on-first-open path. Exact-size immutable responses are streamed into the
Emscripten file system and an origin-private file one at a time, so concurrent multi-hundred-megabyte writes cannot
evict or drop one another and archives larger than Chromium's ordinary HTTP or Cache Storage entry limits are still
reused by a later runtime instance. Cache Storage is only the fallback when OPFS is unavailable. Aggregate project
bytes are reported through `LOAD_PROGRESS`; in default ON_DEMAND mode, persistent storage being unavailable or full falls back to the normal fetch without
blocking the game. Large videos are handed to the browser media pipeline by URL so it can issue Range requests
instead of copying the complete movie into the Emscripten file system. KiriKiri keeps its 256 KiB-block VLFS Range
reader and refuses a large response that ignores a requested range rather than silently buffering the whole file.

Native RPG Maker MV/MZ checkpoints use the engine's `DataManager` and a temporary private storage slot. The bridge
also executes the standard `$gameSystem.onBeforeSave()` and `onAfterLoad()` hooks at the same lifecycle boundaries
as the engine save/load scenes. This preserves engine- and plugin-owned resume state such as the current BGM/BGS
without inventing host-specific playback behavior. EasyRPG, mkxp, ONS and KiriKiri restore through their core state
or native save APIs and do not use these RPG Maker Web hooks.

Butterscotch is an independent GameMaker runtime. Its host config points to an exact project index containing one
root `data.win`. Read-only WasmFS files use Content I/O Range reads and persistent block reuse; only native saves
optionally use OPFS. The adapter renders on a centered 640×480
`OffscreenCanvas`, forwards keyboard and standard gamepad state, emits load progress, captures bounded direct
checkpoints, restores them in a new Worker instance and reports a core-initiated exit through the common lifecycle.
The Target accepts only GameMaker data versions supported by the pinned Butterscotch core and runtime states its
checkpoint status reports as supported.
The first four browser gamepad slots retain their indices, including disconnected or unsupported holes.
Each input frame requires the core's atomic `setGamepads` export; the adapter and core must be released together.
Game code owns controller selection and multiplayer behavior. The adapter does not merge devices or select by game name.
Checkpoint restore submits the current complete gamepad snapshot before resuming the runner, so a delayed first
animation-frame poll cannot make already connected controllers appear temporarily disconnected to restored game code.
Keyboard holds are released when the canvas or window loses focus, the document becomes hidden, or the adapter
pauses. A key released outside the game therefore cannot remain stuck; paused sessions ignore new key presses.

TyranoScript projects use the engine already present in the imported game and run in a per-Launch isolated origin.
The host injects the small, independently licensed bridge aggregated from the maintained fork; the aggregate runtime
does not redistribute TyranoScript itself. The adapter connects over a strict `MessageChannel`, delegates standard
gamepad input to TyranoScript's browser input layer, captures a bounded semantic snapshot without a thumbnail and
restores it in a fresh frame without opening the game's load menu. Restore uses TyranoScript's normal load lifecycle,
including its current BGM replay, and waits for `load-complete` before reporting ready. A game `[close]` command is
translated into the common `EXIT_REQUESTED` event instead of leaving the host on a closed or black frame.

Modern TyranoScript uses its native gamepad input. Old engines without the event
API use only the bridge's keyboard mapping (A/Start to Enter, B to Escape and
D-pad to arrows); the same press does not also emit gamepad events. Real keyboard
events remain available. This preserves existing legacy confirmation/cancellation
without requiring every core to implement cancellation.

WASM-4 consumes one content-addressed cart of at most 64 KiB and verifies its exact byte length and SHA-256 before
starting the core. The maintained fork exposes a host-independent Web module with keyboard and standard-gamepad
input, screenshots, bounded `wasm4-state-v1` checkpoints and direct restore in a fresh instance. Checkpoints bind
WASM memory, exported mutable globals and the bounded WASM-4 disk to the exact cart digest.

ONS is a separate Provider Target rather than an RPG Maker generation. A Host launches target
`onscripter-yuri` through Provider Module V1 and only interacts with the returned `PlayerRuntimeV1`;
the ONS adapter config and constructor are private implementation details of the Provider.

Each session must use its own frame. `exit()` pauses the core and removes library-owned DOM and globals; the host
then discards that frame to release Emscripten's document-level input hooks.

An optional `requestClose()` asks the native window to close and restores live
input for its confirmation UI. Its promise acknowledges dispatch, not accepted
closure: a refusal or cancellation leaves the session running. The Host hides
its own exit dialog, waits for `EXIT_REQUESTED` and persists its final snapshot
before offering navigation or restart. `exit()` remains unconditional resource
cleanup for cancellation, failures and unsupported native close requests.

`EXIT_REQUESTED` is an optional lifecycle event rather than a Target admission requirement. An adapter that can
reliably observe a game ending through its title/menu UI or process boundary may translate it into one
`EXIT_REQUESTED` event. The shared controller then immediately leaves the running state, makes checkpoint capture
unavailable and releases the adapter. A host should subscribe before `mount()`, finish its play session and leave
or close the Player when it receives this event. Targets that cannot observe their own termination remain valid;
the host ends those sessions through `exit()`.

KiriKiri is also an independent Provider Target. A Host launches target `kirikiri2-kag` through
Provider Module V1 and never imports the KiriKiri adapter config or constructor.

The KiriKiri Target exports the native files observed from a completed player
save, including KAG calls and image-backed native serialization. It preserves
their original paths and includes system data in the same checkpoint; this is
`GAME_SAVE`, not a Wasm memory snapshot. A new instance imports the complete
bundle before startup, and the player loads through the game's own UI. Normal
Host close queues the existing window close event. Native confirmation and veto
remain game behavior. Once accepted, the adapter drains the original tick and
its finalizer writes before finalization and export. Ordinary background/manual
exports only flush supported metadata; they never close the native window.

The host supplies a project file index and the explicit project-relative XP3
entry selected during import. The adapter captures the complete quiescent
save-file set without creating an extra bookmark or choosing a player slot.
An ordinary export drains the frame and retains the Host's paused/running
state after capture.

A checkpoint's optional `screenshot` describes its save point. KiriKiri attaches the game's own KAG
`lockSnapshot()` image to the checkpoint that contains a new player bookmark (`saveBookMarkToFile` without
`savehist=false`), so save menus and confirmation dialogs stay out of the save card. Exports that only carry
system variables or system bookmarks such as the KAG start anchor are marked `UNCHANGED`, and the Host keeps the
save's existing screenshot. Other screenshots wait up to 3 seconds for a stable KAG frame while the engine runs,
so a scene transition is not captured as a black or fading frame.

The KiriKiri Web core does not expose its native pad-key conversion in Emscripten builds. It uses the shared
Provider gamepad cursor (enabled by default); Ruffle uses the same implementation with PointerEvents (disabled
by default). Adapters expose `gamepadCursor` with an actual input surface and event protocol, without private
polling or drawing implementations. After mount, optional `PlayerRuntimeV1.getGamepadCursor()` returns a public
controller (`getState(): {enabled, defaultEnabled}`, `setEnabled(boolean)`), or null for unsupported adapters.
This instance capability does not change the manifest or checkpoint contract.

D-pad/left stick move the pointer inside the game surface, A/B hold and release left/right mouse buttons, and LB
reduces speed to 20%. These controls are consumed before native gamepad/keyboard mappings; other controls,
other gamepads and host menu chords remain available. Host input policy selects the claimed Gamepad.index.
Closing, pausing, checkpointing, losing focus, disconnecting or exiting releases held mouse buttons without clicks.
Resuming waits for neutral input. Disabling gates held controls before returning them to native mappings. Drag
movement carries the full buttons mask and release after movement exceeding 4 CSS pixels does not emit click.
Each normal button edge first sends motion at the virtual position with the previous buttons mask. Consumers
that cache coordinates from motion (including SDL) must not click at a stale physical mouse position after
startup, restoration, or toolbar use. Cancellation still releases without movement or activation.
Cursor polling reads the raw gamepad source without advancing the stateful host chord detector.
The shared gamepad filter remains installed until exit so cursor and host filtering have one stable lifecycle.
Hosts own per-game preferences; adapters never persist user settings. Relative mouse/pointer lock is not supported.

EmulatorJS creates WebGL contexts with a retained drawing buffer in its isolated runtime iframe, before loading
the frontend or core. This keeps the displayed frame available for review and save screenshots after pause when
native framebuffer capture is unavailable or has a different orientation. The override leaves 2D contexts and
the host window unchanged and is restored when the runtime exits. Native framebuffer capture remains preferred.

ONScripterYuri receives its native standard-gamepad D-pad and face-button events through SDL. The adapter adds
only the missing standard left-stick direction mapping, with dead-zone hysteresis and complete key release on
exit. It also creates the core's WebGL context with a retained drawing buffer so host-requested review and save
screenshots contain the displayed frame instead of a cleared black buffer.

## Native settings

When EmulatorJS native settings are open, the Provider hides its virtual gamepad until the settings close. This applies to controls, display and core panels, preserving the current pause state. A missing native panel fails without exposing an empty native menu. The Host owns navigation back to its settings; it must leave the iframe unobstructed while a native panel is active.

## Optional Input Diagnostics

Provider Module V1 exposes optional `startInputDiagnostics()` with bounded `read`, `clear` and idempotent `stop`.

RPG Maker XP/VX/VX Ace (`mkxp`) and MV/MZ optionally expose `getGameEditor()` on `PlayerRuntimeV1`. It returns a host-neutral editor with `categories()`, paginated `entries(category, query, offset, limit)`, and `set(category, id, value)`. MV/MZ read and write the engine's live `$gameParty`, `$gameVariables`, `$gameSwitches`, and party actor APIs through the existing isolated MessageChannel; XP/VX/VX Ace execute equivalent RGSS1/2/3 queries inside the mkxp-z Ruby sandbox at a safe yield point (including while paused) over the core's required editor mailbox ABI. Both support gold, item/weapon/armor counts, variables (including paged nested arrays and objects/hashes), switches, actor attributes, skills, states, classes, and party members. Unsupported variable values are read-only. The optional `selfSwitches` interface lists maps and events independently in pages. It lists only events with a self switch used as an event-page appearance condition, and each event includes the referenced switch keys, page numbers, and page summaries. MV/MZ read the current map from `$dataMap` and load other maps' project JSON on demand after validating against `$dataMapInfos`; XP/VX/VX Ace read the current map from `$game_map` and load other maps' `.rxdata`/`.rvdata`/`.rvdata2` files on demand via `load_data` after validating against `MapInfos`, then write through `$game_self_switches` and mark `$game_map.need_refresh = true`. Both verify the map, event, and referenced switch key before writing, then read the switch back. Edits affect the current game state; persistence follows the game's normal save flow.
It observes existing input events, gamepad reads and adapter delivery boundaries only while enabled. It never polls
extra gamepad frames, synthesizes inputs or pauses/resumes a game. The Host may refresh snapshots at up to 10 Hz.
The history retains 64 transitions; gamepad values are quantized for diagnostics only. Unsupported observation points
remain unavailable and `coreRead` is always false: an input API call is not evidence that a game acted on it.
EmulatorJS delivery observation applies to single-player; MV/MZ use the existing isolated bridge STATUS cadence.
Other inaccessible isolated frames explicitly remain unavailable. Sessions are cleaned up on disable and exit.

## Optional Audio Diagnostics

Provider Module V1 exposes optional `startAudioDiagnostics()` with bounded `read()` and idempotent `stop()`.
It passively observes live `AudioContext` instances created in the runtime realm (including isolated bridges) without
creating, resuming, mutating or interrupting audio playback. `read()` reports whether Web Audio is observable, the
effective context state (`running`, `suspended`, `closed`, `interrupted` or `UNINITIALIZED`), sample rate, channel
count, live context count, RMS/peak/dBFS output levels, clipping state and browser-reported latency when available.
OfflineAudioContext instances are excluded. Unobservable environments explicitly report `observable: false`. All hooks
are restored on runtime exit.

## Optional Network Diagnostics

Provider Module V1 exposes optional `startNetworkDiagnostics()` with bounded `read()` and idempotent `stop()`.
It passively aggregates cumulative session traffic from managed Content I/O (including preload when enabled),
same-origin runtime frame resource timings, and isolated web bridge resource timings without altering requests,
caching, or retry behavior. `read()` reports whether network usage is observable, cumulative `networkBytes`,
`cacheHitBytes`, `requests`, active `inflight` operations, `retries`, whether the runtime is currently `waiting`
for network recovery, and Content I/O cache state (`cacheBackend`, `memoryCacheBytes`, `cacheDegrades`).
Stopping a diagnostic handle does not reset session-lifetime totals; all observers are released on runtime exit.

## Startup tasks

A core can request a choice before mount completes by emitting `STARTUP_INTERACTION` with an invocation-local `id`, a `title`, and unique `{id, label}` choices. The Provider remains `MOUNTING`; the Host presents these choices and calls the optional `respondToStartupInteraction(id, choiceId)` operation. Invalid or stale answers fail instead of selecting another entry. An event with `interaction: null` clears the question. `exit()` cancels the pending question and releases the startup session without waiting for application startup to return. Selection readiness is not game readiness: regular input and checkpoints keep their normal state restrictions. A core may suspend its execution deadline only while a published choice is actionable; loading and selected application startup remain bounded.

`LOAD_TASK` reports an invocation-local unique `id`, a public `kind`, explicit
`RUNNING`, `COMPLETED` or `FAILED` state, and optional exact byte progress.
All declared Targets pass through shared environment and mount barriers. Content I/O
preparation and materialization add byte-aware tasks; EmulatorJS and independent
loaders bridge their own promises through the same event contract. Only present
BIOS, parent and restore inputs create their corresponding tasks.

An operation completes only when its preparation promise returns, including cache
commit, extraction, native mounting or restore work at that boundary. A byte counter
at 100 percent is still RUNNING. Unknown totals remain indeterminate; when total size
is unknown (such as on-demand Range reads during startup), `progress` may report
monotonic downloaded bytes with `totalBytes: null` while keeping the step indeterminate. Parallel tasks
keep independent identities. Failure never reports completion; aborted or exited
instances suppress late events while retaining cleanup ownership of late resources.
Task reporting stops after startup and does not observe ordinary gameplay reads.
The optional `summary: true` marks an overall span. Hosts show only the latest active
summary when no specific running step is visible; independent BIOS and ROM tasks
remain concurrent. Completed rows move above running work in a bounded display.
Indexed project entries share one preparation task per category across successive
file reads, including idle gaps. Adapter readiness closes this phase; completing
one file never announces that the project is ready. File progress still reaches
content consumers unchanged and is not reported as project-wide byte progress.
Hosts may retain a three-row display but must retain hidden active tasks internally.
Readiness remains the mount/restore lifecycle boundary, not a screenshot or title screen.
`LOAD_PROGRESS` remains available for existing consumers.

## Optional content loading preference

`RuntimeHostV1.contentLoading?: "ON_DEMAND" | "PRELOAD"` is a device preference,
not an Envelope resource or Target transport policy. Missing means ON_DEMAND.
PRELOAD prepares the entire managed content set in persistent storage before
mounting the native consumer, emits LOAD_PROGRESS, and holds generation leases
until exit. Storage failure is explicit in this mode; the Host may offer retry
or a switch back to ON_DEMAND. Default optional-cache fallback remains unchanged.
See [Content I/O](content-io.md#explicit-download-before-startup) for source coverage,
validation, cancellation and native-loader boundaries. This optional Host field
does not change the core Reader/bridge ABI or checkpoint formats.

The optional public Target capability `contentLoading` is projected from the
private game input policy: RANGE / ON_OPEN expose `ON_DEMAND_AND_PRELOAD`, EAGER
exposes `PRELOAD_ONLY`, and unmanaged loaders omit it. It is part of the exact
manifest/Envelope/runtime capability comparison. Manifest V2 inputs publish maxFileBytes from the same
Content I/O policy (null for unmanaged inputs); limits apply to each delivered file, including individual
FILE_TREE entries. Bridges and workspace implementation details remain private. Hosts show a choice only for dual-mode Targets, a fixed full
loading indication for preload-only Targets, and no cache controls otherwise.
Product starts resolve device preferences against the actual Launch Target,
including restores and quick starts; unsupported Targets receive no preference.
Preview retains default on-demand behavior. A streaming fallback action is only
valid for dual-mode Targets; fixed/hidden modes must not overwrite device preferences.

### Original content cache ownership

EasyRPG now publishes `contentLoading: ON_DEMAND_AND_PRELOAD`: default game/RTP reads remain lazy and use immutable index identities; explicit PRELOAD commits the complete indexed content before launch. EmulatorJS external BIOS and single-disc CUE track files, and MAME Arcade BIOS bundles, all use the same persistent Content I/O store as ROMs and Parent ROMs. The application does not automatically evict valid original content by age or size. Quota denial follows the existing default-mode fallback and explicit-PRELOAD failure contract.


### Session disc availability

Envelope capabilities remain the exact Target declaration. Multi-disc resources and controls are absent. A single CUE disc retains its referenced BIN/audio tracks through the managed `game-files` resource. Restoration checks the frozen core fingerprint and complete Game active content hash before mounting.

### Content requirements and native acceptance

Manifest V2 optionally declares closed `contentRequirements` rules and paired
`arcadeDAT` assets. `DECRYPTED_NCSD_NCCH` requires a valid decrypted executable
3DS container. `FLYCAST_CARTRIDGE` binds hardware and a core-owned ROM catalog to
the shipped core digest. FBNeo's `arcadeDAT` binds its exported DAT, core archive
and provenance; the fork exports the DAT from the actual shipped Wasm. Provider
packaging verifies every declared asset and its pairing. Hosts consume verified
facts through their content domain without importing runtime source or starting
a browser during validation. Candidate overrides cannot replace a paired core
without also replacing and validating its catalog or DAT. Full candidate bundles
require every core input to match the declared source digest before any cached
materialization is reused. Loose development overrides remain scoped to the PFB.

Azahar and FBNeo expose a native content-load receipt: zero means pending, one
means accepted, minus one means rejected and minus two means encrypted content. EmulatorJS startup events and frame
counters alone do not complete these Targets' startup barriers. FBNeo's native
error-screen branch returns a failed load. Azahar exposes a separate asynchronous
state-load receipt; startup restore waits for success and fails on rejection,
rather than accepting the wrapper's early callback. The adapter owns these native
details and reports failures through Module V1.

### EmulatorJS download cache retirement

Content I/O is the sole persistent owner of original game, BIOS and Parent content. The pinned Retrom 4.2.3 frontend uses `EJS_disableDatabases=true`. The obsolete `EJS_CacheLimit` is not configured. All EmulatorJS Targets share this frontend.

Before loading EmulatorJS, its Provider retires only existing `EmulatorJS-Cache`, `EmulatorJS-roms`, `EmulatorJS-bios` and `EmulatorJS-core` download databases. It never deletes pre-existing native saves, `EmulatorJS-states`, or Content I/O databases. A blocked or unavailable deletion is bounded and reported diagnostically; disabled download caching still prevents old cache contents from being read or duplicated. At runtime, the EmulatorJS Provider isolates `/data/saves` onto an ephemeral in-memory `MEMFS` mountpoint (never mounting `IDBFS` or syncing to browser-global IndexedDB) and disables `EmulatorJS-states` storage so host-owned checkpoints remain the sole persistence boundary across launches and accounts. The Host does not access EmulatorJS storage internals.


Native Web resources declare an immutable index, explicit entryFile, origin and entryUrl. The Host mounts its isolated shell and connects the scoped STAT/READ bridge; script-relative URLs, dynamic imports, Workers and media use ordinary native paths served through that bridge. No derived credential is part of the envelope. HTTP and LOCAL restore descriptors are explicit alternatives; LOCAL is an in-memory review checkpoint returned by RuntimeHost.loadRestore.

## Touch gamepad

`RuntimeHostV1.touchGamepadEnabled?: boolean` supplies the initial preference before mount; omitted means enabled.
`PlayerRuntimeV1.getTouchGamepad?.()` returns a controller for an installed layout, or `null` when unavailable.
Its `getState()` reports the enabled preference and `setEnabled(boolean)` applies it immediately. Hiding releases
virtual buttons and axes. Pausing, host input suppression and physical-controller activity may temporarily hide
the layout without changing this preference; touching the game does not re-enable an explicitly disabled layout.

`RuntimeHostV1.touchStickMode?: "FIXED" | "FLOATING"` selects the on-screen stick behaviour for one launch; omitted
means `FLOATING`. A floating stick takes the touch-down point as its centre, so landing off-centre never starts with a
direction, and drags the centre along once the finger passes the rim. `FIXED` reads directions from the resting centre.
`PlayerRuntimeV1.getTouchStick?.()` returns `{getState(): {mode}}` while the runtime renders a stick, or `null`; the
mode cannot change until the next launch, so a Host records a new choice and applies it on the next mount.

The Host owns persistence by selected `coreId` in its own origin. Providers share layout and input code across
TIC-80, PPSSPP, KiriKiri2, Apple2JS, MV and the existing mkxp integration. Nested and isolated game pages receive
the same setting through their adapter or verified channel. See [input mapping](input-mapping.md) for layouts.

## Host keyboard shortcuts

`getInputCapabilities().hostShortcuts` declares which `MENU` and `PAUSE` actions the Host may reserve.
The Host calls the required `setHostShortcutPolicy({menu, pause})` method to select actual bindings:
`menu: "Escape"` for a conventional player, `menu: "KeyM"` for an immersive player, or `null` to leave
menu input with the game; `pause: true` reserves `Pause` and `KeyP`. A null policy disables all capture.
Policy can be set before mount and remains inactive until the runtime is RUNNING or PAUSED. Undeclared
shortcuts are rejected. The method is part of the current Provider Module V1 contract.

Providers capture their own game window and emit `{type: "HOST_SHORTCUT", shortcut: "MENU" | "PAUSE"}`
through `subscribe`. Hosts handle that event without inspecting frames or private engine protocols.
MV/MZ and Tyrano carry policy and events on their existing origin/source-verified, session/nonce-bound
MessagePort channels. Neither arbitrary window messages nor optional diagnostic snapshots are control events.
The Host still owns keyboard navigation of its own menus and dialogs.

Capture ignores editable fields (including shadow-DOM composed paths), composition,
Ctrl/Alt/Meta combinations and already consumed events. A reserved key emits once until release or blur;
its repeated keydown events are consumed without another Host action, so holding the shortcut does not
leak presses to the game. Consumed presses and their releases do not reach the game. `setInputFilter` suppression and null policy
remove listeners, and exit tears them down. Native settings panels retain their own keyboard navigation.
Hosts disable the policy while their overlays own input and restore it after closing the overlay.

## Render resolution

Targets whose canvas backing resolution tracks viewport and device pixel ratio may declare an optional sorted
`capabilities.renderResolutions` list from `"auto"`, `"720p"`, `"1080p"`, `"1440p"` and `"native"`. Omitting the
field keeps fixed-resolution cores free of extra controls.

`RuntimeHostV1.renderResolution` passes the Host's per-core initial preference before mount; omitted defaults to
`"auto"`. `PlayerRuntimeV1.setRenderResolution(mode)` hot-switches the active pixel budget while `RUNNING` or
`PAUSED` and rejects undeclared values with `PLAYER_RUNTIME_CAPABILITY_UNSUPPORTED`. Default `"auto"` caps
responsive cores such as KiriKiri2 to a 1080p pixel budget (never upscaling smaller viewports), `"720p"`/`"1080p"`/
`"1440p"` cap to their respective pixel budgets while preserving aspect ratio, and `"native"` tracks the display
DPR up to a 4K ceiling (`3840×2160`, max edge `4096`). Hosts persist the user's choice per `coreId`.
