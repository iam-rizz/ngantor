import { createHash } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";
import { E2E_PORT, E2E_TOKEN } from "./e2e/constants";

const PORT = E2E_PORT;
const tokenHash = createHash("sha256").update(E2E_TOKEN).digest("hex");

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
    // Fresh DO storage per run; the token hash is passed as a var so no secret file is written.
    command: [
      "rm -rf apps/cloudflare/.wrangler/e2e-state",
      "npm run build -w packages/web",
      "npm run build -w adapters/claude-code",
      [
        "npx wrangler dev -c apps/cloudflare/wrangler.jsonc",
        `--port ${PORT} --ip 127.0.0.1`,
        "--persist-to apps/cloudflare/.wrangler/e2e-state",
        `--var NGANTOR_TOKEN_HASHES:${tokenHash}`,
      ].join(" "),
    ].join(" && "),
    cwd: "../..",
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: { WRANGLER_SEND_METRICS: "false", CI: "1" },
  },
});
