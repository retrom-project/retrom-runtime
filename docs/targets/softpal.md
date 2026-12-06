# SoftPAL / sena-rs

Base project discovery, runtime file enumeration and mounting exclude `.retrom/`
preprocessing directories. Their files cannot replace or supply a base entry.

The independent `retrom-runtime/softpal` Target binds the `softpal` platform to the `softpal` core. Its source is the Retrom fork of sena-rs (repository name `softpal-rs`), with the fixed `softpal-host-v1` browser ABI. The Provider pins an immutable Web Release with source and license material; declarations and build checks do not establish compatibility with every game.

Supply the complete game directory as a project ZIP. Keep `data.pac` and its companion PAC archives, loose data and fonts at their original relative paths. A loose project must contain `script.src` and the engine archive list (`archive.dat` or `data/archive.dat`). No BIOS is required. Executables are data and are never executed as host programs.

`textEncoding` explicitly selects `sjis`, `gbk` or `utf8`; the default is `sjis`. `language` selects the engine's `jp`, `cn` or `tc` field where the game format supports language fields; it does not translate a game or identify a patch by its title. The complete native directory and its supported archive/script versions determine compatibility.

The optional `soundApi` selects the script's SE calling convention. `auto` (the default) follows the engine's existing script-clock detection. `combined` uses the two-argument load and five-argument combined play calls; `preloaded` uses separate three-argument load and play calls. Select this explicitly when native engine evidence contradicts the automatic detection. It changes SE argument handling, without changing the script, language or other engine features.

The browser core uses Emscripten and JavaScript Promise Integration (JSPI). It requires a browser providing `WebAssembly.Suspending`; Chrome is the acceptance browser. Positional reads use shared Content I/O with bounded adaptive fetch windows. Both on-demand and explicit full preload use the same persistent content cache. Preload must finish and verify the complete project before the engine starts.

The standard controller operates the shared cursor, with directions for movement and A for a single left-click action. Keyboard and mouse remain available. Pause, volume, frame count and screenshots use the public lifecycle.

Checkpoint semantics are `GAME_SAVE`: perform a native ordinary or quick save, then allow the host to synchronize the complete save-file set. A new Launch imports that set before initialization; use the game's LOAD function to resume. Global configuration writes and reading text do not create gameplay save points. The public Provider boundary applies the shared gzip layer once. Missing actual progress is reported as `NO_SAVE`, without placeholder data.

The uncompressed serialized checkpoint is limited to 128 MiB, including JSON and
base64 expansion. Native file bytes are bounded at 96 MiB, with the serialized
limit accounting for the remaining metadata. Multiple slots share this budget;
the browser core and Provider codec validate it on both export and restore.

## Static resource patches

Version-1 `SOFTPAL_RESOURCE_PATCH` manifests under `.retrom/launches/<id>.json`
register an exact size/SHA-256 inventory of `.retrom/patches/<id>/`. A unique
validated patch is selected at import; multiple patches require an explicit
choice. Administration and review project Original plus verified patch schemes
through the shared launch selector, retaining language, sound API and unrelated
options. Players use the saved single scheme.

The controlled options are `overlayRoot`, optional `overlayFontPath` and
`textEncoding` (`sjis`, `gbk`, `utf8`). `language=cn` selects an authored language
field/archive list; it does not create translated resources. All active loose
resources and search paths precede active PAC files, then the original search.
Display encoding does not change the original PAC member-name encoding.

Unselected `.retrom` content, launch manifests and other patches never enter the
project index, preload, reads or native mount. Patched native saves use
`${contentDigest}:${overlayRoot}` scope; original saves retain the content-digest
scope. Cross-scheme restore fails before boot. Static preparation may decode a
documented text container or mapping table; native patch EXE/DLL execution and
machine-code hooks are not part of this contract. A patch font is primary with
per-glyph fallback to the core CJK face.
