# Development and releases

## Local development

Use Node.js 24 and the npm version recorded in [package.json](../package.json).

```bash
npm ci
npm run ci:checks
npx playwright install --with-deps chromium
npm run test:content-io:ci
npm run package:check
```

`npm run build` compiles TypeScript and the project's own browser bridges. It does not compile third-party cores. `npm test` runs this build before the test suite. The package check verifies the packaged runtime and offline host tool independently of the source checkout.

Vitest starts its Node 24 workers with `--experimental-wasm-stack-switching` so the real JSPI checkpoint and exit regressions can suspend Wasm stacks. This enables the actual V8 API; the tests do not replace it with a successful stub.

`ci:checks` runs lint, type checking, the Vitest suite, self-contained Node script tests and support-catalog verification. Lint-policy regression tests check the current complexity, file-size and exclusion settings. `test:scripts` includes release and Content I/O tooling tests; the product-baseline evidence test remains in Content I/O stage S00 as `baseline.integration.mjs`, where `CONTENT_IO_ENV` and real PFB evidence are required.

`npm run check:duplicates` runs the pinned jscpd 5.4.2 binary as part of `ci:checks`. It scans project-owned JS/JSX/TS/TSX across the repository and new paths, including production scripts and bridge sources. Clones need at least 120 tokens and 10 lines; comments and whitespace are ignored, consistent identifier renaming is recognized, and JS/TS formats are compared together. Test/declaration files, dependencies, build/cache directories and the two generated isolated `bridge.js` outputs are excluded; their source files remain scanned.

The committed `.jscpd-baseline.json` is empty. All previously recorded clones have been refactored into shared implementations, so any detected clone fails the gate. Detector regression tests exercise new paths, renamed/cross-file/same-file copies, baseline line shifts, additional copies, exclusions and empty scans. The checks job uploads `.artifacts/duplicates/` after success or failure with file/line details. This adds no CI job or release step.

The [native baseline](https://github.com/kucherenko/jscpd/blob/master/docs/rust.md#baseline) uses content fingerprints and copy counts. To deliberately accept additional duplication, run `npm run check:duplicates -- --update-baseline` and review the baseline diff and its justification in the PR. The normal check never updates the baseline.

`test:content-io:ci` runs the public synthetic Content I/O fixtures in headless Chromium: preload, fallback, cancellation, persistence, cross-Session reuse and bounded windows. It needs no PFB or downloaded game core. To reuse a local browser, set `RETROM_CHROME_EXECUTABLE`. Results and failure traces go to `.artifacts/content-io/ci/`; private game and host-product acceptance retain their existing stage runners.

On PRs, source/package checks and browser tests run alongside a conditional component materialization job. Ordinary changes build the distribution offline from the checked component index. Changes to dependency pins, component members or their mapping must also download and verify the real upstream bytes and compare the complete materialized Providers. The `quality` job requires all three jobs to succeed.

Tagged releases validate the tag identity and source constraints, build the formal release and validate the package before publishing. Lint, type checking, unit/script tests, support-catalog verification and browser tests run before tagging through the PR quality gate. Stable tags must already be on master; RC tags may come from a feature branch after that branch passes the PR gate.

After changing platform names, core names, product bindings or Provider declarations, run `npm run docs:platforms` and commit the generated [support catalog](supported-platforms-and-cores.md) with the change. The quality workflow rejects an outdated catalog.

## Provider packaging

Provider builds aggregate the fixed release assets declared in [provider-sources.json](../provider-sources.json) and the [EmulatorJS source catalog](../src/providers/emulatorjs/source-catalog.ts). Third-party source changes and core compilation belong to the maintained forks; see [Adding a core](adding-a-core.md) and [Maintaining upstream forks](maintaining-forks.md).

Before publishing a release tag, also run:

```bash
npm run components:check
npm run release:build
npm run distribution:check
```

`provider:build` is the explicit, complete third-party materialization gate used by dependency maintenance and local candidates. `release:build` is the metadata-only publisher: it never fetches core releases. `components:verify` derives source/member mappings again from the verified materialization and requires them, every installed file, the client, fingerprints and complete bundle identity to equal the indexed build. See [component distribution](component-distribution.md) for the update procedure. Real game import, play, input and save/restore acceptance remain separate host-product checks.

## Versioned artifacts

An immutable GitHub tag `vX.Y.Z` is the release version source. Both Provider manifests, client exports and own-package names use `X.Y.Z`. Source files do not maintain an independent package or Provider release version. GitHub release assets are the distribution artifacts; this repository is not published to npm.

Each release contains:

| Artifact | Contents |
| --- | --- |
| `emulatorjs-own-X.Y.Z.tar.gz` | Runtime-owned EmulatorJS Provider client, declarations, integrity, fingerprints, bridge files and notices |
| `retrom-runtime-own-X.Y.Z.tar.gz` | Runtime-owned independent Provider files |
| `retrom-runtime-host-tool-X.Y.Z.tar.gz` | Offline host tool and production dependencies |
| `runtime-inputs.json` | Distribution V2: complete snapshot of all installed files and fixed transport sources |

These are the only four deploy assets in `release/distribution/`. The upload gate checks exact filenames, whole-archive digests, own member closure, matching host-tool source identity and the complete installed integrity. Third-party core files, licenses and sources remain in their original fixed releases; the manifest references them once by artifact ID and selects their exact archive members. Each manifest is a full snapshot; unchanged components retain their older tag rather than requiring a chain of previous runtime manifests.

A bundle is still identified by `bundleSha256`, the SHA-256 of its `integrity.json`, which lists every installed path, size, hash and media type. Its identity and the per-Target core fingerprints are independent of transport grouping. Own packages use deterministic ustar + gzip; changing archive grouping does not change core bytes or checkpoint formats.

Formal builds require a validated annotated tag at the released commit and `RETROM_PROVIDER_BUILD_MODE=release`. Untagged candidate builds use `0.0.0-dev`; their descriptor has `release: null`. Tagged releases include the actual tag and commit. A PFB client receives the installed base's verified Provider manifest version.

Formal `release:build` validates both Provider source catalogs and the locked component input digests: stable runtime tags reject component tags ending in `-rc.N`; RC runtime tags may pin them. All indexed builds reject development core inputs and local core overrides.

Every build records the actual source-tree digest and both verified Provider bundle, manifest and module hashes alongside the host-tool archive. Consumers must use the matched set rather than combining artifacts based only on a version string.

## Transport and local candidates

The current Retrom installer and PFB base preparation still consume their released Distribution V1 descriptor and chunks. This change prepares the V2 publisher; it does not change the production lock or installer. Do not pin V2 in Retrom until its installer phase is complete. Explicit `provider:build`, `candidate:build` and `rebuild-provider-base` retain complete V1 candidate bundles/chunks for the existing PFB workflow; they are never part of the V2 release upload list.

Local core candidates are explicit development inputs. They do not replace stable release pins or add Target declarations. Candidate assets must match the declared source, metadata and adapter ABI before entering a Provider; core-specific asset closure rules are described in [Maintaining upstream forks](maintaining-forks.md#candidate-asset-closures).

An ESM distribution can retain its relative paths through candidate aggregation. Declare its archive, per-file manifest and checked-in distribution layout in `provider-sources.json`. Candidate staging verifies the descriptor, archive and every member before mapping runtime files into `assets/` and retaining the corresponding license and source material under `licenses/`. For a new Target declared in the runtime catalog, `node scripts/rebuild-provider-base.mjs <verified-base> <empty-output> <core-input-root>` assembles the two Providers from the verified base and selected build outputs in `<core-input-root>/core-inputs.json`. Its paired input descriptor records `release: null`. Import the prepared result into the isolated PFB with its ordinary Provider base import command.

EmulatorJS frontend changes follow the [4.2.3 fork maintenance guide](emulatorjs-frontend.md).
