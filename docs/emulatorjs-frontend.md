# EmulatorJS frontend fork

Every EmulatorJS Target uses the `retrom-project/EmulatorJS` frontend based on upstream
`v4.2.3`. `src/providers/emulatorjs/source-catalog.ts` pins its repository, tag,
commit and `emulatorjs.7z` archive size/digest. Provider assets use one `assets/4.2.3/`
root. The runtime never downloads upstream `4.2.3.7z` or `4.3.0-pre.7z` during packaging.

The six product cores migrated from the pre frontend are bsnes, Genesis Plus GX Wide,
freeintv, Azahar, DOSBox Pure and Supermodel. The frontend migration preserves their core
bytes, Target IDs, `coreFingerprint` values and checkpoint formats. The later Supermodel
pedal fix in `retrom-core-g84bc106b45b2-r2` changes that core's binary and fingerprint.
Its adapter ABI and checkpoint format remain unchanged; existing checkpoints were restored
in a different Launch and continued accepting input after the fix. A changed core
fingerprint warns about restore compatibility without preventing the restore attempt.
The declared EJS PPSSPP component also shares this frontend; the product PSP binding
remains the independent PPSSPP.

The frontend fork owns registration, native callback state export, optional controller
port settings, whole-archive loading and Asyncify startup waiting. retrom-runtime owns
Provider lifecycle, bounded checkpoint storage/restore, input policy and Content I/O.
Do not patch downloaded third-party JavaScript during Provider assembly.

The fork's `retrom-imports.json` freezes core members that do not have separate maintained
fork artifacts. It records their former published Provider, original provenance, size
and SHA-256. These provenance fields do not trigger downloads. The fork builds against its
own fixed import seed, without fetching the former upstream pre archive. Cores with their
own repositories continue to use the existing fixed fork releases from this catalog.

The fork's ordinary `npm run build` packages only the frontend and works without a core
seed or download cache. Historical cores are explicit independent components, each with its
original data/report bytes and an indexed provenance/license inventory. `cores.json` is a
shared metadata component; the PPSSPP resource ZIP belongs to its own core component.
`source-catalog.ts` pins the frontend and each required component independently. A later
core release updates only that component pin; other components retain their existing tags.

Use the fork's `RETROM.md` for reproducible builds and selective component publication.
Verify local candidates in the same named Retrom PFB before publishing. A candidate
frontend archive can populate the normal verified Provider input; it must pass the same
member and core digest checks as a published archive. Do not put local paths, candidate
identities or unpublished descriptors into Retrom's production runtime lock.

For frontend-only updates, compare all Target fingerprints with the currently released
Provider and retain checkpoint formats. Acceptance covers Review Preview, Product Launch,
real gameplay, standard gamepad directions/start/confirmation/actions, UI checkpoint creation,
a different Launch restoring an old checkpoint and continuing input. Title screens and
increasing diagnostic frame counters alone do not pass. Also exercise empty packaging input
and download caches with the former pre source unavailable, then verify first Provider
installation and a second startup through Retrom's manifest-driven installer.

Runtime publishes the complete [component distribution manifest](component-distribution.md)
and its own Provider packages, referring to these original artifacts without republishing
them. Complete materialization remains an explicit dependency verification/PFB operation.
Retrom's pin command, first-start installer and PFB downloader support Distribution V2.
They verify the manifest and downloaded assets/members, reuse verified cached bytes,
and activate a complete installation before collecting unused managed bundles and artifacts.
Subsequent starts of the same installed manifest skip downloads; an image update reuses
unchanged artifacts and downloads only changed ones. A failed update preserves the previous
active installation and its required cache. The V1 input reader remains available for
already published descriptors. Acceptance covers empty-cache installation, repeated startup,
incremental updates, cleanup after successful activation and preservation after failure.
