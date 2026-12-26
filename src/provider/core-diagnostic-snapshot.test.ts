import {describe, expect, it} from "vitest";
import {readCoreDiagnosticSnapshot, sanitizeDiagnosticSnapshot} from "./core-diagnostic-snapshot.js";

describe("core diagnostic snapshot sanitization", () => {
  it("sanitizes primitives, circular refs, non-finite numbers, and enforces byte ceilings", () => {
    const circular: Record<string, unknown> = {ok: true, inf: Number.POSITIVE_INFINITY, big: 42n, fn: () => 1};
    circular.self = circular;
    expect(sanitizeDiagnosticSnapshot(circular)).toEqual({ok: true, inf: null, big: "42", self: null});
    expect(sanitizeDiagnosticSnapshot("not-an-object")).toBeNull();
    expect(sanitizeDiagnosticSnapshot([1, 2, 3])).toBeNull();

    const oversized: Record<string, unknown> = {};
    for (let i = 0; i < 64; i++) {oversized[`k${i}`] = "x".repeat(2000);}
    const bounded = sanitizeDiagnosticSnapshot(oversized, 1024);
    expect(bounded).toMatchObject({truncated: true, maxBytes: 1024});
    expect(Number(bounded?.originalBytes)).toBeGreaterThan(1024);
  });

  it("reads sync/async core diagnostic methods safely and ignores throwing or timed-out cores", async () => {
    expect(await readCoreDiagnosticSnapshot({diagnostics: () => ({schema: "catsystem2.v1", scenes: 3})}))
      .toEqual({schema: "catsystem2.v1", scenes: 3});
    expect(await readCoreDiagnosticSnapshot({getDiagnosticSnapshot: async () => ({vm: "ok"})}))
      .toEqual({vm: "ok"});
    expect(await readCoreDiagnosticSnapshot({diagnostics: () => {throw new Error("boom");}}))
      .toBeNull();
    expect(await readCoreDiagnosticSnapshot({getDiagnosticSnapshot: () => new Promise(() => {})}, 20))
      .toBeNull();
  });
});
