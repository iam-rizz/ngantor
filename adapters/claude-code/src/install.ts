import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { DetailLevel } from "@ngantor/core";

const MARKER = ".ngantor/hook.mjs";
const shellQuote = (s: string) => `"${s.replace(/["\\$`]/g, "\\$&")}"`;
// Claude Code may run hooks with a PATH that lacks node, so the interpreter is pinned at install time.
// A version manager can remove that binary on upgrade, so node on PATH is the fallback, and a hook
// that cannot start still exits 0 so the agent is never blocked.
export const hookCommand = (nodePath: string = process.execPath) =>
  `N=${shellQuote(nodePath)}; [ -x "$N" ] || N=node; "$N" "$HOME/.ngantor/hook.mjs" || true`;
const HOOK_TIMEOUT_SECONDS = 3;
const TOKEN_PATTERN = /^ngt_live_[A-Za-z0-9_-]{43}$/;
// PostToolUse is deliberately absent: core maps successful tool calls to nothing.
const TOOL_EVENTS = ["PreToolUse", "PostToolUseFailure"];
const PLAIN_EVENTS = [
  "SessionStart",
  "SubagentStart",
  "SubagentStop",
  "Notification",
  "Stop",
  "SessionEnd",
];

type Json = Record<string, unknown>;
interface Group {
  matcher?: unknown;
  hooks?: unknown;
  [key: string]: unknown;
}

export interface InstallOptions {
  home: string;
  url: string;
  token: string;
  detail: DetailLevel;
  hookSource: string;
}

const isObject = (x: unknown): x is Json =>
  typeof x === "object" && x !== null && !Array.isArray(x);

function isNgantorCommand(h: unknown): boolean {
  return isObject(h) && typeof h.command === "string" && h.command.includes(MARKER);
}

function validate(url: string, token: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid hub URL: ${url}`);
  }
  const local = parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !local) {
    throw new Error(
      "Hub URL must use https:// (plain http is only allowed for localhost/127.0.0.1)",
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error("Hub URL must not contain embedded credentials; pass the token with --token");
  }
  if (!TOKEN_PATTERN.test(token)) {
    throw new Error(
      "Invalid token: expected the format ngt_live_ followed by 43 URL-safe characters",
    );
  }
}

function readSettings(path: string): Json | null {
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(
      `${path} is not valid JSON; fix it by hand and run again (nothing was changed)`,
    );
  }
  if (!isObject(parsed)) {
    throw new Error(
      `${path} is not a JSON object; fix it by hand and run again (nothing was changed)`,
    );
  }
  const bad = `${path} has an unexpected "hooks" shape (expected an object of arrays); fix it by hand and run again (nothing was changed)`;
  if (parsed.hooks !== undefined) {
    if (!isObject(parsed.hooks)) throw new Error(bad);
    for (const groups of Object.values(parsed.hooks)) {
      if (!Array.isArray(groups)) throw new Error(bad);
    }
  }
  return parsed;
}

// Writes via temp file + rename inside the real target's directory, so symlinked files stay links.
function writeAtomic(path: string, content: string, mode?: number): void {
  const target = existsSync(path) ? realpathSync(path) : path;
  const fileMode = mode ?? (existsSync(target) ? statSync(target).mode & 0o777 : 0o644);
  const tmp = `${target}.ngantor-tmp-${process.pid}`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, "wx", fileMode);
  try {
    writeSync(fd, content);
  } finally {
    closeSync(fd);
  }
  try {
    chmodSync(tmp, fileMode);
    renameSync(tmp, target);
  } catch (err) {
    unlinkSync(tmp);
    throw err;
  }
}

const serialize = (settings: Json) => `${JSON.stringify(settings, null, 2)}\n`;

// Removes Ngantor commands from every group; groups/events left empty are dropped.
function stripNgantor(hooks: Json): Json {
  const out: Json = {};
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) {
      out[event] = groups;
      continue;
    }
    const kept: unknown[] = [];
    for (const group of groups as unknown[]) {
      if (!isObject(group) || !Array.isArray(group.hooks)) {
        kept.push(group);
        continue;
      }
      const remaining = group.hooks.filter((h) => !isNgantorCommand(h));
      if (remaining.length === group.hooks.length) kept.push(group);
      else if (remaining.length > 0) kept.push({ ...group, hooks: remaining });
    }
    if (kept.length > 0 || groups.length === 0) out[event] = kept;
  }
  return out;
}

function backupOnce(path: string): void {
  const backup = `${path}.ngantor-backup`;
  if (existsSync(path) && !existsSync(backup)) copyFileSync(path, backup);
}

export async function install(opts: InstallOptions): Promise<void> {
  validate(opts.url, opts.token);
  const claudeDir = join(opts.home, ".claude");
  const settingsPath = join(claudeDir, "settings.json");
  const settings = readSettings(settingsPath) ?? {};
  if (!existsSync(opts.hookSource)) throw new Error(`Hook file not found: ${opts.hookSource}`);

  const existing = isObject(settings.hooks) ? settings.hooks : {};
  const hooks = stripNgantor(existing);
  const entry = { type: "command", command: hookCommand(), timeout: HOOK_TIMEOUT_SECONDS };
  for (const event of [...PLAIN_EVENTS, ...TOOL_EVENTS]) {
    const group: Group = TOOL_EVENTS.includes(event)
      ? { matcher: "*", hooks: [entry] }
      : { hooks: [entry] };
    const prior = hooks[event];
    hooks[event] = [...(Array.isArray(prior) ? prior : []), group];
  }

  const ngantorDir = join(opts.home, ".ngantor");
  mkdirSync(ngantorDir, { recursive: true });
  mkdirSync(claudeDir, { recursive: true });
  copyFileSync(opts.hookSource, join(ngantorDir, "hook.mjs"));
  const config = { url: opts.url, token: opts.token, detail: opts.detail };
  writeAtomic(join(ngantorDir, "config.json"), `${JSON.stringify(config, null, 2)}\n`, 0o600);

  backupOnce(settingsPath);
  writeAtomic(settingsPath, serialize({ ...settings, hooks }));
}

export async function uninstall(opts: { home: string }): Promise<void> {
  const settingsPath = join(opts.home, ".claude", "settings.json");
  const settings = readSettings(settingsPath);
  if (settings && isObject(settings.hooks)) {
    const hooks = stripNgantor(settings.hooks);
    if (JSON.stringify(hooks) === JSON.stringify(settings.hooks))
      return removeInstalledFiles(opts.home);
    const { hooks: _old, ...rest } = settings;
    const next: Json = Object.keys(hooks).length > 0 ? { ...rest, hooks } : rest;
    backupOnce(settingsPath);
    writeAtomic(settingsPath, serialize(next));
  }
  removeInstalledFiles(opts.home);
}

function removeInstalledFiles(home: string): void {
  rmSync(join(home, ".ngantor", "hook.mjs"), { force: true });
  rmSync(join(home, ".ngantor", "config.json"), { force: true });
}
