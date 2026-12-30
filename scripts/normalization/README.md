# Host content normalization

`normalize-content` is the host-only boundary used before entry configuration,
content identity and the host's shared STORE packager. No conversion module is
imported by a browser adapter, TJS VM or engine loader. The host first receives
an owned copy; mounted originals, patches, metadata and covers stay read-only.

`registry.mjs` is the complete explicit registration list. A plugin declares a
stable `id`, positive integer implementation `version`, `platforms`, supported
`formats`, `phase` (`container` or `resource`) and numeric `priority`. Containers
expand first. Within each phase, lower priority runs first, then UTF-8 ID order.
Adding a format requires a plugin and a registration, without changing import
or packaging. Parameters must come from supplied structures, indexes or static
modules; editable titles never select behavior.

- `probe(context)` only reads the complete game's file facts and locators. It
  returns an empty array when unmatched, or plans for archives/related groups.
  Each plan declares its format, consumed `claims` and complete output paths.
  Container plans can explicitly declare existing files in `overrides`; each
  must have a replacement output. Undeclared writes over retained files fail.
  A launcher declares its claimed file as `launchDomain`. Multiple independent
  launch domains fail before conversion rather than combining their payloads.
  A per-phase cache shares bounded XP3 and static-module inspection.
- `convert(context, plan)` writes standard resources below this operation's
  private phase `outputRoot` and returns exact file facts and validation counts.
  Detailed temporary logs can use the separate request-owned `auditRoot` and
  never enter the game file manifest. Plugins do not write ZIPs, publish managed
  content or clean arbitrary directories.

The pipeline probes all registrations in a phase and validates its plans before
converting. The resource phase receives the resulting effective file facts and
bounded locators, so embedded XP3 files pass through the same resource converters
as external files. Its `original` view retains immutable reception facts and
locators for filter discovery when an overlay replaces a native module. Original
modules are evidence only; they do not replace the active overlaid files.
Overlapping input claims, competing output paths or writes over retained files
raise `RUNTIME_NORMALIZATION_CONFLICT`; registration order cannot hide a conflict.
Malformed matched structures, missing filter parameters, ambiguous parameters,
conversion errors and manifest mismatches stop the operation. They never become
an unmatched fallback. If every plugin is unmatched, the original facts continue
through ordinary entry recognition, validation, identity and STORE packaging;
unmatched is neither import failure nor a claim of playable support.

Plans cover the whole game rather than stopping after its first protected file.
The KiriKiri container plugin recognizes the supported PE32 Molebox 4/STEELBOX
loader vocabulary (both the `0x893` stream cipher and the `0x1770` LCG-table plus
Blowfish-CBC variant). It derives the substitution table, header fields, stage,
Blowfish tables and catalog password from connected loader structures, validates
catalog/package CRC32 and the complete VFS tree, and checks every extracted
block's CRC16.
Embedded packages follow their native mount order; later entries shadow earlier
entries. Files retain their paths relative to the executable, the original EXE
retains its bytes, and unrelated external siblings remain present. Hidden files
retain the loader's MD5 lookup key of the C-locale uppercase UTF-16 path; their
opaque backing data and namespace descriptor stay outside game enumeration.
The KiriKiri adapter installs this immutable query namespace before VM startup,
so a hidden resource opens by its native query without inventing its filename.
Executable node flags describe data and never authorize native execution.
Exact shared block aliases are accepted only with identical decoding fields;
partial overlaps and conflicting aliases fail. Multiple launch wrappers in the same
folder coalesce only when a namespace contains every other entry with identical
native name hashes, flags and verified payloads, including a shared executable.
Equal namespaces use stable path order; independent or conflicting launch
domains still fail before conversion. Original wrapper bytes remain present.
Additional DLL/registry injection, external dynamic mounts and conditional physical-file fallback fail
explicitly. Other loader shapes need their own
format evidence; recognizing an EXE never authorizes executing its Windows code.
Container metadata does not establish which XP3 the original engine selects.
Reviewers use the existing entry configuration for the intended startup file;
resource extraction alone does not establish playable support.

Offline tooling can call `inspectMoleboxResources` and `moleboxResource` from
`molebox-vfs.mjs` to inventory and decode data while retaining unsupported
loader fields, package metadata ranges and native node flags as facts.
This API does not produce a launch plan or enable native hooks. The container
normalizer still rejects injection and conditional physical fallback. Both
paths require complete tree validation, metadata CRC32 and payload CRC16.

The Enigma Virtual Box adapter recognizes a PE32 or PE32+ (x86-64) TLS callback
whose initializer reads the package configuration from the second-last section:
the `%DEFAULT FOLDER%\` prefix (separate or inline), counted UTF-16 package masks,
compression flag and the embedded package offset/size (across `kirikiri`,
`artemis`, `bgi`, `shiina`, `catsystem2`, `yuris`, `qlie` and `softpal`). Masks are matched only beside the executable;
matched files without the `EVB\0` header are ignored, as the native enumerator
does. Only header layout 3 is read: one length-prefixed preorder metadata block,
payload offsets relative to its end, fully consumed metadata and bounded
ranges. Packages are ordered by descending header timestamp and the first
same-name virtual file wins. Stored resources and indexed 65536-byte aPLib
blocks use the same bounded resource decoder with strict range and termination checks.
Both prefix-based and full-mask PE32 configuration layouts require connected loader
instruction evidence. Registered or redirected file records, other virtual roots and
other layouts fail explicitly. Registry data is not applied. Reviewers still select
the extracted startup entry.

`pe-containers.mjs` exposes separate offline helpers for a unique complete PE
inside an outer PE's overlay and an original PE32 prefix retained by a verified
full-mask Virtual Box loader. Section ranges, directory ranges and complete
resource trees must validate. Prefix recovery preserves native section bytes
and uses retained loader metadata for the original import, relocation and TLS
directories; it never executes loader code. A consumer must additionally
validate the recovered engine's own structure before selecting an ABI.

The Enigma Protector VFS adapter recognizes a connected PE32 bootstrap and
its bounded self-XOR stages. It derives the master configuration key from the
supplied PE sections, verifies both configuration digests, and decodes its
aPLib data. External mount masks come from the loader's IDEA-encrypted dynamic
configuration. The importer resolves only those masks within the executable's
default folder; it does not scan arbitrary companion files by extension.

Embedded and configured external packages retain their native stable descending
timestamp order. The first virtual same-name file wins, and an action-zero
virtual file overrides its physical sibling. Original executables and mounted
packages retain their bytes. The decoder handles the native per-record state
reset, 8192-byte raw blocks and indexed 65536-byte compressed blocks. Paths,
counts, expansion, block ranges and stream termination are bounded. DWORD
zero padding is accepted only for the bootstrap's aligned XOR input.

The supported boundary excludes disk-export actions, COM registration and
paths outside the executable domain; recognized unsupported metadata fails.
Package publisher signatures are parsed as counted fields but are not
authenticated; configuration digest checks do not establish publisher identity.
The subsequent resource phase independently checks XP3 resources and converts
their protection normally. No native executable, DLL or protection VM runs
during import. A converted container alone does not establish engine/plugin,
language or save compatibility.

The X'moe PSB container adapter recognizes connected PE32 code structures for
the companion resource name, index XORs, filename hash, payload key and text
rotation. Bounded candidates can recover an additive section representation;
the adapter validates independent code/table references rather than executing
the protection VM or identifying a game. It verifies the complete CHuffman
index, names and payload ranges, decodes bounded LZ4 blocks, and rebuilds marked
PSB v2 strings as standard UTF-8 while preserving non-text sections. Other
native patch mechanisms require separate format evidence.

Converted scripts live under a distinct `.retrom/patches/` directory. The
original module, companion package and base resources remain present. A bounded
`.retrom/launches/` manifest binds source and generated file facts. Runtime
configuration selects a unique recognized patch through the existing explicit
`overlayRoot` option; reviewers can select original resources or a patch as a
separate launch scheme without changing the project entry. Alternative resources
remain separate, so selection precedes the effective resource view, and switching
these schemes does not require another conversion. Manifest discovery validates
paths, complete resource membership, size and SHA-256; a present DLL or successful
launch is not proof of translation. Multiple independent container domains remain
an explicit import ambiguity. Native file-blocking hooks are not guessed from
archive names or applied to unrelated content.

The SoftPAL resource-patch plugin (`softpal-resource-patch`) runs in the resource
phase with `preserveClaims: true`, keeping all original archives, executables and
DLLs untouched while emitting isolated `.retrom/patches/<id>/` overlays and
`SOFTPAL_RESOURCE_PATCH` manifests under `.retrom/launches/<id>.json`. It handles
four generic packaging formats without executing native code:
- Loose overlay patch directories declared by `Longinus.ini` or carrying their own
  `ARCHIVE.DAT` and `TEXT.DAT` (decrypting `$`-prefixed `TEXT.DAT` in place to
  preserve script byte offsets, rewriting `ARCHIVE.DAT` subpaths, copying `CHS.TBL`,
  transcoding overlay CSVs to UTF-8 and omitting bitmap `DEFAULT_FONT.DAT` when
  a codepage table is active).
- PE `RT_RCDATA` `RPCK` v1 (zstd/raw) patch DLLs, decoding `STRINGS.JSON` into
  `TEXT_OVERRIDE.BIN` (`PALTXOV1`), extracting packed resources and copying
  statically referenced companion fonts (`AddFontResource*` + `.rdata` TTF) and
  localized opening videos (`<stem>.wmv` + `<stem>_*.wmv`).
- Enigma Virtual Box patch launchers (compressed or uncompressed, embedded and
  external packages) optionally linked via PE imports/`.rdata` to a `RT_RCDATA`
  UTF-8 JSON text-override DLL (or standalone JSON text DLLs).
- MoleBox 4 / STEELBOX (`0x893` and `0x1770`) patch launchers whose VFS supplies
  resources and a validated text override table (`STRINGS.JSON` or DLL-referenced
  line-indexed text file mapped against `data.pac/TEXT.DAT`). Multiple independent
  patch launchers emit separate `.retrom/launches/` manifests so configuration
  fails closed with `RUNTIME_LAUNCH_REQUIRED`.

The KiriKiri plugin groups related CxFilterFS XP3s by table format and salt, confirms the
filter for each group, and preserves every outer archive path. It also handles
authenticated fixed-XOR/native filters in ordinary-name XP3s and bounded PE
overlays; see [Kiri import normalization](../kirikiri/README.md). Ordinary XP3,
unhandled variants and unrelated files retain their bytes. Base/patch archives
remain separate so their engine-defined overlay order is preserved. Shared XP3,
bounded locator, path, digest and static-PE helpers own common format primitives.

The PS2 gzip normalizer (`ps2-gzip-chd`) runs in the resource phase exclusively
for `platformId: "ps2"` single-file `.gz` (or gzip-magic `1f 8b 08`) disc images.
It streams `gunzip` in bounded memory with Node.js built-in `zstd` into a seekable
CHD v5 (`zstd`) `.chd` file using 64-bit (`BigInt`) offsets up to DVD-9 sizes
(16 KiB hunks / 2048-byte units with `DVD ` metadata for 2048-byte ISOs, and
19,584-byte hunks / 2448-byte units with `CHT2` metadata for 2352-byte raw CDs),
deduplicating repeated/zero hunks via `COMPRESSION_SELF` and recording full hunk
CRC-16, map CRC-16, `rawsha1`, and overall `sha1` integrity fields. Both `pcsx2-ps2`
and `play-ps2` consume the resulting `.chd` over HTTP Range without scanning an
unindexed gzip stream at launch. Non-`.gz` PS2 images (`.chd`, `.iso`, `.cso`,
`.zso`, `.bin`, `.img`), multi-file inputs, and other platforms pass through
unchanged; corrupt, truncated, or non-ISO `.gz` inputs fail cleanly with
`RUNTIME_PS2_GZIP_INVALID` (or `RUNTIME_PS2_GZIP_LIMIT` above bounds).

A bounded CPU Worker performs probes and conversion without loading DAT or
executing native files. Intermediate files use a separate owned workspace, so
an in-place logical rewrite cannot truncate its input. Once both phases succeed,
only final files are moved to the host's flat `outputRoot` paths. The parent owns
both fresh directories, waits for worker termination on error/cancel, and reclaims
the workspace plus any failed request output. Late cancellation
during termination is checked before returning success. The host rechecks staged
facts, packages once, durably publishes and switches references atomically; its
existing retirement and upload-cleanup policies remain authoritative.

The bounded normalization receipt records source TREE hash, plugin ID/version,
formats, source/output size and SHA, independently verified output count, resource
validation counts and explicit metadata exceptions. Container receipts include
overridden inputs and a `CONTAINER_FILE_OVERRIDE` detail with both size/digest
pairs. Temporary detailed audits
are not game files. Content/save identity uses actual output path/size/SHA only,
never a converter version; a converter upgrade does not touch existing games.

The fork's Python offline front end calls this same packaged `normalize-content`
command, with an explicitly supplied tool path. Python owns reception and shared
STORE publication, and contains no independent decoding/filter implementation.

The generic host command scheduler separately bounds conversion admission,
waiting and execution. See [host protocol](../../docs/runtime-module.md) for
budgets; a Worker alone does not isolate interactive command slots.
