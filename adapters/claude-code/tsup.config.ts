import { defineConfig } from "tsup";

export default defineConfig({
  entry: { hook: "src/hook.ts", cli: "src/cli.ts" },
  format: ["esm"],
  platform: "node",
  target: "node22",
  outExtension: () => ({ js: ".mjs" }),
  noExternal: [/.*/],
  splitting: false,
  clean: true,
});
