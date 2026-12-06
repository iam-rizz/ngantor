import { createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const TEST_TOKEN = "ngt_live_test-token-primary";
const TEST_TOKEN_2 = "ngt_live_test-token-secondary";
const TEST_HERMES_SECRET = "test-hermes-secret-not-real-0123456789abcdef";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// Outside Latin-1 on purpose: the name must never travel in a header (headers are ByteStrings).
const TEST_ADMIN_USER = "Rizky Ñandú 😀";
const TEST_ADMIN_PASSWORD = "correct horse battery";
const TEST_ITERATIONS = 1000;

// Same format as hashPassword in core, with few iterations so tests stay fast.
function testPasswordHash(password: string): string {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(password, salt, TEST_ITERATIONS, 32, "sha256");
  return `pbkdf2-sha256$${TEST_ITERATIONS}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_TOKEN,
          TEST_TOKEN_2,
          TEST_ADMIN_USER,
          TEST_ADMIN_PASSWORD,
          TEST_HERMES_SECRET,
          NGANTOR_HERMES_SECRET: TEST_HERMES_SECRET,
          NGANTOR_ADMIN_USER: TEST_ADMIN_USER,
          NGANTOR_ADMIN_PASSWORD_HASH: testPasswordHash(TEST_ADMIN_PASSWORD),
          NGANTOR_SESSION_SECRET: randomBytes(30).toString("hex"),
          NGANTOR_TOKEN_HASHES: `${sha256(TEST_TOKEN)},${sha256(TEST_TOKEN_2)}`,
        },
      },
    }),
  ],
  test: { include: ["test/**/*.test.ts"] },
});
