import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const BUN = process.env.BUN_BIN ?? "bun";
const SCRIPT = fileURLToPath(new URL("../scripts/login-secrets.ts", import.meta.url));
const PASSWORD = "correct horse battery";

const run = (user: string, format: string) =>
  spawnSync(BUN, ["--no-env-file", SCRIPT, "--user", user, "--format", format], {
    input: PASSWORD,
    encoding: "utf8",
  });

describe("login-secrets --format env", () => {
  it.each([
    ["a single quote", "o'brien"],
    ["a #", "rizz #1"],
    ["a newline", "rizz\nNGANTOR_SESSION_SECRET=x"],
    ["a tab", "rizz\tadmin"],
  ])("refuses a user name with %s", (_label, user) => {
    const res = run(user, "env");
    expect(res.status).toBe(1);
    expect(res.stdout).toBe("");
    expect(res.stderr).toContain("cannot be written to a .env file");
  });

  it("keeps such a name for --format wrangler", () => {
    const res = run("o'brien #1", "wrangler");
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("# value: o'brien #1");
  });
});
