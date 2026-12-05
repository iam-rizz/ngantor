import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { DetailLevel } from "@ngantor/core";

const MARKER = ".ngantor/hook.mjs";
const COMMAND = 'node "$HOME/.ngantor/hook.mjs"';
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
  return parsed;
}

function writeAtomic(path: string, content: string, mode?: number): void {
  const tmp = `${path}.ngantor-tmp-${process.pid}`;
  writeFileSync(tmp, content, mode === undefined ? undefined : { mode });
  if (mode !== undefined) chmodSync(tmp, mode);
  renameSync(tmp, path);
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
  const entry = { type: "command", command: COMMAND, timeout: HOOK_TIMEOUT_SECONDS };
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
    const { hooks: _old, ...rest } = settings;
    const next: Json = Object.keys(hooks).length > 0 ? { ...rest, hooks } : rest;
    backupOnce(settingsPath);
    writeAtomic(settingsPath, serialize(next));
  }
  rmSync(join(opts.home, ".ngantor", "hook.mjs"), { force: true });
  rmSync(join(opts.home, ".ngantor", "config.json"), { force: true });
}
