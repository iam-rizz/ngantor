import { homedir } from "node:os";
import { mapClaudeCodeHook } from "@ngantor/core";
import { loadConfig } from "./config";
import { send } from "./send";
import { STALE_EVENT_MESSAGE, warnOnce } from "./warn";

// Safety net above the 1 s fetch timeout; unref'd so it never keeps the process alive by itself.
const HARD_EXIT_MS = 1400;

function problemFor(
  status: number | "timeout" | "network",
  error?: string,
): { kind: string; message: string } | null {
  if (status === "timeout") return { kind: "timeout", message: "Hub tidak membalas dalam 1 detik" };
  if (status === "network") {
    return { kind: "network", message: `Hub tidak terjangkau${error ? `: ${error}` : ""}` };
  }
  if (status >= 200 && status < 300) return null;
  if (status === 401) {
    return { kind: "unauthorized", message: "Hub menolak token: periksa NGANTOR_TOKEN" };
  }
  if (error === "stale_event") return { kind: "stale_event", message: STALE_EVENT_MESSAGE };
  return { kind: `http_${status}`, message: `Hub membalas ${status}${error ? ` (${error})` : ""}` };
}

export async function runHook(
  stdin: string,
  env: NodeJS.ProcessEnv,
  home: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  try {
    const cfg = loadConfig(env, home);
    if (!cfg) {
      warnOnce(home, "bad_config", "NGANTOR_URL atau NGANTOR_TOKEN belum diatur", now());
      return;
    }
    if (cfg.detailInvalid) {
      warnOnce(home, "bad_config", "detail harus none, basic, atau full; memakai none", now());
    }
    let payload: unknown;
    try {
      payload = JSON.parse(stdin);
    } catch {
      return;
    }
    const ev = await mapClaudeCodeHook(payload, { detail: cfg.detail, now: now() });
    if (!ev) return;
    const res = await send(cfg, ev);
    const problem = problemFor(res.status, res.error);
    if (problem) warnOnce(home, problem.kind, problem.message, now());
  } catch {
    // The hook must never fail the agent.
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  try {
    setTimeout(() => process.exit(0), HARD_EXIT_MS).unref();
    await runHook(await readStdin(), process.env, homedir());
  } catch {
    // Swallowed on purpose: see runHook.
  } finally {
    process.exitCode = 0;
  }
}

void main();
