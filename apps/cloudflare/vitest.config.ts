import { createHash } from "node:crypto";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const TEST_TOKEN = "ngt_live_test-token-primary";
const TEST_TOKEN_2 = "ngt_live_test-token-secondary";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_TOKEN,
          TEST_TOKEN_2,
          NGANTOR_TOKEN_HASHES: `${sha256(TEST_TOKEN)},${sha256(TEST_TOKEN_2)}`,
        },
      },
    }),
  ],
  test: { include: ["test/**/*.test.ts"] },
});
