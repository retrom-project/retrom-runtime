# Original standalone core sources

`provider-sources.json` may declare a published original standalone distribution
with explicit `sourceKind: "original"`. This is distinct from existing fork
sources, whose `retrom-core-…-rN` tag and metadata rules remain unchanged. It does
not register a Target or supply a game-specific launch path.

The original source variant requires a strict `vX.Y.Z` or numbered
`vX.Y.Z-rc.N` tag, fixed commit and adapter ABI, an explicit metadata filename,
exact repository/tag-derived metadata and asset URLs, and pinned byte counts
and SHA256 for every archive/license. It also requires the same owned
`distribution` declaration used by the standalone candidate loader. Unknown
fields, duplicate assets, unsafe paths, undeclared files, digest mismatches and
expanded-size violations are rejected.

Published metadata uses `RETROM_CORE_RELEASE_V1`: repository/tag/commit/coreId,
ABI, source digest, version and prerelease markers must agree. It identifies
all pinned assets and the complete two-build archive comparison. A branch
candidate descriptor cannot stand in for this metadata. Stable Runtime tags
continue to reject RC core tags.

Aggregation validates all assets and expands the archive through the existing
bounded distribution reader and repository-owned browser/support allowlist
before publishing any files. Actual expanded runtime and license files enter
the Provider record set; the aggregate does not merely copy an unexpanded tar.
Existing formal-build override rejection remains in force. Local PFB candidates
may explicitly use the established `release:null`/verified core override path.

Move a core out of `developmentInputs` only after its real immutable Release is
available and repository, tag, commit, metadata and all asset digests have been
verified. Do not write a planned tag, local directory or candidate digest into a
formal lock. Runtime does not compile the core. After the fixed source is
registered, run the normal input/build/check/release gates and then update
Retrom through its published Runtime pin command.
