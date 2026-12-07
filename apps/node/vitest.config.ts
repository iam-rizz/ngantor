import { defineConfig } from "vitest/config";

// Each test starts the hub as a Bun subprocess, so allow for process start-up.
export default defineConfig({
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 30_000 },
});
