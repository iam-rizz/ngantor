import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerMessage } from "@ngantor/core";

const BUN = process.env.BUN_BIN ?? "bun";
const APP_DIR = join(import.meta.dirname, "..");
const READY = /ngantor hub listening on http:\/\/0\.0\.0\.0:(\d+)/;
const READY_TIMEOUT_MS = 15_000;

export interface Hub {
  url: string;
  stop(signal?: NodeJS.Signals): Promise<number | null>;
  // Resolves when the process ends, whether or not it ever became ready.
  exitCode: Promise<number | null>;
  stderr(): string;
}

export const tempDir = (prefix = "ngantor-node-"): string => mkdtempSync(join(tmpdir(), prefix));

function launch(env: Record<string, string>, dataDir: string): ChildProcess {
  return spawn(BUN, ["--no-env-file", "src/main.ts"], {
    cwd: APP_DIR,
    // A minimal environment keeps the developer's own NGANTOR_* settings out of the tests.
    env: { PATH: process.env.PATH ?? "", PORT: "0", NGANTOR_DATA_DIR: dataDir, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

// Starts `bun src/main.ts` and waits for the ready line. Rejects (with stderr) if the process exits first.
export async function startHub(env: Record<string, string>, dataDir = tempDir()): Promise<Hub> {
  const child = launch(env, dataDir);
  let out = "";
  let err = "";
  child.stderr?.setEncoding("utf8").on("data", (d: string) => {
    err += d;
  });
  const exitCode = new Promise<number | null>((resolve) =>
    child.on("exit", (code) => resolve(code)),
  );
  const port = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`hub not ready: ${err}`)), READY_TIMEOUT_MS);
    child.stdout?.setEncoding("utf8").on("data", (d: string) => {
      out += d;
      const m = READY.exec(out);
      if (m?.[1]) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    void exitCode.then((code) => {
      clearTimeout(timer);
      reject(new Error(`hub exited with ${code}: ${err}`));
    });
  });
  return {
    url: `http://127.0.0.1:${port}`,
    exitCode,
    stderr: () => err,
    async stop(signal = "SIGTERM") {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
      return exitCode;
    },
  };
}

// Runs the hub expecting it to fail at start-up; returns its exit code and stderr.
export async function runUntilExit(
  env: Record<string, string>,
  dataDir = tempDir(),
): Promise<{ code: number | null; stderr: string }> {
  const child = launch(env, dataDir);
  let err = "";
  child.stderr?.setEncoding("utf8").on("data", (d: string) => {
    err += d;
  });
  child.stdout?.resume();
  const code = await new Promise<number | null>((resolve) => child.on("exit", (c) => resolve(c)));
  return { code, stderr: err };
}

export interface WsClient {
  ws: WebSocket;
  frames: string[];
  next(): Promise<ServerMessage>;
  nextRaw(): Promise<string>;
  close(): void;
}

export async function openWs(url: string, cookie?: string): Promise<WsClient> {
  const wsUrl = `${url.replace(/^http/, "ws")}/ws`;
  // Node's WebSocket (undici) accepts extra handshake headers through this non-standard option.
  const init = cookie ? { headers: { cookie } } : undefined;
  const ws = new WebSocket(wsUrl, init as unknown as string[]);
  const frames: string[] = [];
  const waiters: Array<() => void> = [];
  let cursor = 0;
  ws.addEventListener("message", (e) => {
    frames.push(String(e.data));
    for (const w of waiters.splice(0)) w();
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("websocket failed to open")));
  });
  const nextRaw = async (): Promise<string> => {
    while (cursor >= frames.length) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    return frames[cursor++] ?? "";
  };
  return {
    ws,
    frames,
    nextRaw,
    next: async () => JSON.parse(await nextRaw()) as ServerMessage,
    close: () => ws.close(),
  };
}
