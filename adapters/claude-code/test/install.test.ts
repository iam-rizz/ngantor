import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hookCommand, install, uninstall } from "../src/install";

const CLI = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const TOKEN = `ngt_live_${"A".repeat(43)}`;
const URL_OK = "https://hub.example.com";
const EVENTS = [
  "SessionStart",
  "PreToolUse",
  "PostToolUseFailure",
  "SubagentStart",
  "SubagentStop",
  "Notification",
  "Stop",
  "SessionEnd",
];
const COMMAND = `N="${process.execPath}"; [ -x "$N" ] || N=node; "$N" "$HOME/.ngantor/hook.mjs" || true`;

let home: string;
let src: string;
const settingsPath = () => join(home, ".claude", "settings.json");
const readSettings = () => JSON.parse(readFileSync(settingsPath(), "utf8"));
const opts = () => ({ home, url: URL_OK, token: TOKEN, detail: "basic" as const, hookSource: src });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ngantor-inst-"));
  src = join(home, "built-hook.mjs");
  writeFileSync(src, "// hook\n");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("install", () => {
  it("creates settings.json when missing, copies hook, writes config 0600", async () => {
    await install(opts());
    const s = readSettings();
    expect(Object.keys(s.hooks).sort()).toEqual([...EVENTS].sort());
    expect(s.hooks.PostToolUse).toBeUndefined();
    expect(s.hooks.PreToolUse).toEqual([
      { matcher: "*", hooks: [{ type: "command", command: COMMAND, timeout: 3 }] },
    ]);
    expect(s.hooks.Stop).toEqual([{ hooks: [{ type: "command", command: COMMAND, timeout: 3 }] }]);
    expect(readFileSync(join(home, ".ngantor", "hook.mjs"), "utf8")).toBe("// hook\n");
    expect(JSON.parse(readFileSync(join(home, ".ngantor", "config.json"), "utf8"))).toEqual({
      url: URL_OK,
      token: TOKEN,
      detail: "basic",
    });
    expect(readFileSync(settingsPath(), "utf8").endsWith("}\n")).toBe(true);
  });

  it("config file is mode 0600", async () => {
    await install(opts());
    expect(statSync(join(home, ".ngantor", "config.json")).mode & 0o777).toBe(0o600);
  });

  it("keeps existing hooks and settings, backs up once", async () => {
    mkdirSync(join(home, ".claude"));
    const original = {
      model: "opus",
      hooks: { Stop: [{ hooks: [{ type: "command", command: "echo hi" }] }], Other: [] },
    };
    writeFileSync(settingsPath(), JSON.stringify(original));
    await install(opts());
    const s = readSettings();
    expect(s.model).toBe("opus");
    expect(s.hooks.Other).toEqual([]);
    expect(s.hooks.Stop).toHaveLength(2);
    expect(s.hooks.Stop[0]).toEqual(original.hooks.Stop[0]);
    const backup = `${settingsPath()}.ngantor-backup`;
    expect(JSON.parse(readFileSync(backup, "utf8"))).toEqual(original);
    await install(opts());
    expect(JSON.parse(readFileSync(backup, "utf8"))).toEqual(original);
  });

  it("install twice does not duplicate entries", async () => {
    await install(opts());
    const once = readFileSync(settingsPath(), "utf8");
    await install(opts());
    expect(readFileSync(settingsPath(), "utf8")).toBe(once);
  });

  it("aborts without writing when settings.json is invalid JSON", async () => {
    mkdirSync(join(home, ".claude"));
    writeFileSync(settingsPath(), "{ nope");
    await expect(install(opts())).rejects.toThrow(/settings\.json/);
    expect(readFileSync(settingsPath(), "utf8")).toBe("{ nope");
    expect(existsSync(join(home, ".ngantor", "config.json"))).toBe(false);
    expect(existsSync(join(home, ".ngantor", "hook.mjs"))).toBe(false);
  });

  it("rejects plain http url and malformed token", async () => {
    await expect(install({ ...opts(), url: "http://hub.example.com" })).rejects.toThrow(/https/);
    await expect(install({ ...opts(), token: "ngt_live_short" })).rejects.toThrow(/token/);
    expect(existsSync(join(home, ".ngantor"))).toBe(false);
    await install({ ...opts(), url: "http://localhost:8787" });
    await install({ ...opts(), url: "http://127.0.0.1:8787" });
  });
});

describe("uninstall", () => {
  it("removes only ngantor entries and config, keeps logs", async () => {
    mkdirSync(join(home, ".claude"));
    const other = { hooks: [{ type: "command", command: "echo hi" }] };
    writeFileSync(
      settingsPath(),
      JSON.stringify({ model: "opus", hooks: { Stop: [other], Foo: [other] } }),
    );
    await install(opts());
    writeFileSync(join(home, ".ngantor", "hook.log"), "log");
    await uninstall({ home });
    expect(readSettings()).toEqual({ model: "opus", hooks: { Stop: [other], Foo: [other] } });
    expect(existsSync(join(home, ".ngantor", "hook.mjs"))).toBe(false);
    expect(existsSync(join(home, ".ngantor", "config.json"))).toBe(false);
    expect(existsSync(join(home, ".ngantor", "hook.log"))).toBe(true);
  });

  it("drops hooks key when nothing else remains, and tolerates missing files", async () => {
    await install(opts());
    await uninstall({ home });
    expect(readSettings()).toEqual({});
    await uninstall({ home });
    const empty = mkdtempSync(join(tmpdir(), "ngantor-empty-"));
    await uninstall({ home: empty });
    expect(existsSync(join(empty, ".claude", "settings.json"))).toBe(false);
    rmSync(empty, { recursive: true, force: true });
  });
});

describe("cli", () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args, "--home", home], { encoding: "utf8" });

  it("exits 1 with a message for bad input", () => {
    const r = run("install", "--url", "http://evil.example.com", "--token", TOKEN);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/https/);
    expect(run("install", "--token", TOKEN).status).toBe(1);
    expect(run("bogus").status).toBe(1);
    expect(run("install", "--url", URL_OK, "--token", TOKEN, "--detail", "x").status).toBe(1);
  });

  it("installs and uninstalls end to end", () => {
    const r = run("install", "--url", URL_OK, "--token", TOKEN, "--detail", "none");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/installed/);
    expect(existsSync(join(home, ".ngantor", "hook.mjs"))).toBe(true);
    expect(JSON.parse(readFileSync(join(home, ".ngantor", "config.json"), "utf8")).detail).toBe(
      "none",
    );
    const u = run("uninstall");
    expect(u.status).toBe(0);
    expect(u.stdout).toMatch(/hook\.log/);
  });
});

describe("fix round 1", () => {
  const seed = (content: string) => {
    mkdirSync(join(home, ".claude"));
    writeFileSync(settingsPath(), content);
  };
  const untouched = (content: string) => {
    expect(readFileSync(settingsPath(), "utf8")).toBe(content);
    expect(existsSync(`${settingsPath()}.ngantor-backup`)).toBe(false);
    expect(existsSync(join(home, ".ngantor", "config.json"))).toBe(false);
    expect(existsSync(join(home, ".ngantor", "hook.mjs"))).toBe(false);
  };

  it.each([
    '{"hooks":[1]}',
    '{"hooks":"x"}',
    '{"hooks":{"Stop":"x"}}',
    '{"hooks":{"Stop":{"a":1}}}',
  ])("aborts without writing on malformed hooks %s", async (content) => {
    seed(content);
    await expect(install(opts())).rejects.toThrow(/nothing was changed/);
    untouched(content);
    await expect(uninstall({ home })).rejects.toThrow(/nothing was changed/);
    untouched(content);
  });

  it("mixed group keeps the user command through install and uninstall", async () => {
    const mixed = {
      hooks: {
        Stop: [
          {
            hooks: [
              { type: "command", command: "echo hi" },
              { type: "command", command: COMMAND },
            ],
          },
        ],
      },
    };
    seed(JSON.stringify(mixed));
    await install(opts());
    await uninstall({ home });
    expect(readSettings()).toEqual({
      hooks: { Stop: [{ hooks: [{ type: "command", command: "echo hi" }] }] },
    });
  });

  it("replaces a legacy bare-node command on reinstall", async () => {
    seed(
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: 'node "$HOME/.ngantor/hook.mjs"' }] }],
        },
      }),
    );
    await install(opts());
    expect(readSettings().hooks.Stop).toEqual([
      { hooks: [{ type: "command", command: COMMAND, timeout: 3 }] },
    ]);
  });

  it("preserves settings.json mode", async () => {
    seed("{}");
    chmodSync(settingsPath(), 0o600);
    await install(opts());
    expect(statSync(settingsPath()).mode & 0o777).toBe(0o600);
    await uninstall({ home });
    expect(statSync(settingsPath()).mode & 0o777).toBe(0o600);
  });

  it("keeps a symlinked settings.json a symlink", async () => {
    mkdirSync(join(home, ".claude"));
    const real = join(home, "dotfiles-settings.json");
    writeFileSync(real, '{"model":"opus"}');
    symlinkSync(real, settingsPath());
    await install(opts());
    expect(lstatSync(settingsPath()).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(real, "utf8")).hooks.Stop).toBeDefined();
    await uninstall({ home });
    expect(lstatSync(settingsPath()).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(real, "utf8"))).toEqual({ model: "opus" });
  });

  it("uninstall with no ngantor entries neither rewrites nor backs up", async () => {
    const content = '{"model":"opus","hooks":{"Stop":[]}}';
    seed(content);
    await uninstall({ home });
    expect(readFileSync(settingsPath(), "utf8")).toBe(content);
    expect(existsSync(`${settingsPath()}.ngantor-backup`)).toBe(false);
  });

  it("rejects urls with embedded credentials", async () => {
    await expect(install({ ...opts(), url: "https://user:pw@hub.example.com" })).rejects.toThrow(
      /credentials/,
    );
  });

  it("replaces a stale config tmp file and keeps config 0600", async () => {
    mkdirSync(join(home, ".ngantor"));
    writeFileSync(join(home, ".ngantor", `config.json.ngantor-tmp-${process.pid}`), "x", {
      mode: 0o644,
    });
    await install(opts());
    expect(statSync(join(home, ".ngantor", "config.json")).mode & 0o777).toBe(0o600);
  });
});

describe("hook command", () => {
  const runHook = (command: string, path: string) => {
    mkdirSync(join(home, ".ngantor"), { recursive: true });
    writeFileSync(
      join(home, ".ngantor", "hook.mjs"),
      'import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.HOME + "/ran", "yes");\n',
    );
    return spawnSync("/bin/sh", ["-c", command], {
      env: { HOME: home, PATH: path },
      encoding: "utf8",
    });
  };
  const ran = () => existsSync(join(home, "ran"));

  it("runs the interpreter pinned at install time", () => {
    const r = runHook(hookCommand(process.execPath), "/nonexistent");
    expect(r.status).toBe(0);
    expect(ran()).toBe(true);
  });

  it("falls back to node on PATH when the pinned interpreter is gone", () => {
    const r = runHook(hookCommand("/gone/node/v1/bin/node"), dirname(process.execPath));
    expect(r.status).toBe(0);
    expect(ran()).toBe(true);
  });

  it("exits 0 when no interpreter can be found", () => {
    const r = runHook(hookCommand("/gone/node/v1/bin/node"), "/nonexistent");
    expect(r.status).toBe(0);
    expect(ran()).toBe(false);
  });

  it("quotes shell metacharacters in the pinned path", () => {
    expect(hookCommand('/a b/$x/"q"/node')).toContain('N="/a b/\\$x/\\"q\\"/node"');
  });
});
