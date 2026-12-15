import { createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";
import {
  E2E_HERMES_SECRET,
  E2E_PASSWORD,
  E2E_PORT,
  E2E_SESSION_SECRET,
  E2E_TOKEN,
  E2E_USER,
} from "./e2e/constants";

const PORT = E2E_PORT;
const tokenHash = createHash("sha256").update(E2E_TOKEN).digest("hex");

// Same format as packages/core hashPassword: pbkdf2-sha256$<iterations>$<salt>$<hash>, base64url.
// 1000 iterations keeps the test hub fast; the hub accepts any count in range.
const E2E_ITERATIONS = 1000;
const salt = randomBytes(16);
const passwordHash = [
  "pbkdf2-sha256",
  E2E_ITERATIONS,
  salt.toString("base64url"),
  pbkdf2Sync(E2E_PASSWORD, salt, E2E_ITERATIONS, 32, "sha256").toString("base64url"),
].join("$");

const E2E_HUB = process.env.E2E_HUB ?? "cloudflare";
if (E2E_HUB !== "cloudflare" && E2E_HUB !== "bun") {
  throw new Error(`E2E_HUB must be "cloudflare" or "bun", got "${E2E_HUB}"`);
}

const builds = ["npm run build -w packages/web", "npm run build -w adapters/claude-code"];

// Fresh DO storage per run; secrets are passed as vars so no secret file is written.
const cloudflareCommand = [
  "rm -rf apps/cloudflare/.wrangler/e2e-state",
  ...builds,
  [
    "npx wrangler dev -c apps/cloudflare/wrangler.jsonc",
    `--port ${PORT} --ip 127.0.0.1`,
    "--persist-to apps/cloudflare/.wrangler/e2e-state",
    `--var NGANTOR_TOKEN_HASHES:${tokenHash}`,
    // Single quotes keep the shell from expanding the `$` separators in the hash.
    `--var NGANTOR_ADMIN_USER:${E2E_USER}`,
    `--var 'NGANTOR_ADMIN_PASSWORD_HASH:${passwordHash}'`,
    `--var NGANTOR_SESSION_SECRET:${E2E_SESSION_SECRET}`,
    `--var NGANTOR_HERMES_SECRET:${E2E_HERMES_SECRET}`,
  ].join(" "),
].join(" && ");

// The Bun hub reads the same NGANTOR_* secrets from its environment. --no-env-file keeps Bun
// from parsing a developer's .env (the hash contains `$`).
const bunCommand = [
  "rm -rf apps/node/.e2e-data",
  ...builds,
  [
    `PORT=${PORT}`,
    "NGANTOR_DATA_DIR=apps/node/.e2e-data",
    `NGANTOR_TOKEN_HASHES=${tokenHash}`,
    `NGANTOR_ADMIN_USER=${E2E_USER}`,
    `NGANTOR_ADMIN_PASSWORD_HASH='${passwordHash}'`,
    `NGANTOR_SESSION_SECRET=${E2E_SESSION_SECRET}`,
    `NGANTOR_HERMES_SECRET=${E2E_HERMES_SECRET}`,
    "bun --no-env-file apps/node/src/main.ts",
  ].join(" "),
].join(" && ");

export default defineConfig({
  testDir: "./e2e",
  // One Office Durable Object holds every test's agents, so tests share state and run in order.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "retain-on-failure" },
  projects: [
    {
      name: "mobile",
      use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 } },
    },
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    command: E2E_HUB === "bun" ? bunCommand : cloudflareCommand,
    cwd: "../..",
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: { WRANGLER_SEND_METRICS: "false", CI: "1" },
  },
});
