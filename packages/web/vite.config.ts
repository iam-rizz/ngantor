import { defineConfig } from "vitest/config";

export default defineConfig({
  build: {
    // Phaser alone is ~1.2 MB minified; it is one cached chunk, not an accident.
    chunkSizeWarningLimit: 1600,
  },
  test: {
    include: ["test/**/*.test.ts", "scripts/**/*.test.ts"],
    environment: "jsdom",
    // panel.test reads style.css?raw; Vitest stubs CSS to "" unless it is processed.
    css: { include: [/style\.css/] },
    // Phaser code needs a real canvas: it is covered by the manual check and the e2e suite.
    coverage: { exclude: ["src/scene.ts", "src/sprites.ts", "src/main.ts"] },
  },
});
