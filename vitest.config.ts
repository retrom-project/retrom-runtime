import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The checkpoint regressions suspend real Wasm stacks in Node 24 workers.
    execArgv: ["--experimental-wasm-stack-switching"],
    environment: "jsdom",
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    restoreMocks: true,
  },
});
