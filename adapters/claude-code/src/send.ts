import type { NgantorEvent } from "@ngantor/core";
import type { AdapterConfig } from "./config";

export const SEND_TIMEOUT_MS = 1000;
const INGEST_PATH = "/ingest/claude-code";

export interface SendResult {
  status: number | "timeout" | "network";
  error?: string;
}

async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const body: unknown = await res.json();
    const code = (body as { error?: unknown } | null)?.error;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

export async function send(
  cfg: AdapterConfig,
  ev: NgantorEvent,
  timeoutMs = SEND_TIMEOUT_MS,
): Promise<SendResult> {
  try {
    const res = await fetch(`${cfg.url.replace(/\/+$/, "")}${INGEST_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.token}` },
      body: JSON.stringify(ev),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) return { status: res.status };
    return { status: res.status, error: await errorCode(res) };
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    if (name === "TimeoutError" || name === "AbortError") return { status: "timeout" };
    return { status: "network", error: e instanceof Error ? e.message : undefined };
  }
}
