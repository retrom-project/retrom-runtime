# Intellivision

`emulatorjs/freeintv` uses the Retrom EmulatorJS 4.2.3 frontend and the unchanged
freeintv binary imported from the former pre package, pinned by archive and core hashes. It accepts a single Intellivision cartridge and uses the
standard libretro gamepad, with shoulder buttons opening the numeric keypad.
The host supplies both `exec.bin` and `grom.bin` as BIOS resources. ECS, multi-disc
are not declared. Instant checkpoints use the shared bounded gzip
storage contract. The core compatibility report digest is recorded in
`artifactSetSha256`; it identifies the bundled report, not an exact core source commit.
The frontend reads the immutable bundled report without a cache-busting query.
