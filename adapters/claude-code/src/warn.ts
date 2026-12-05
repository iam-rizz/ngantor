import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const WARN_INTERVAL_MS = 60 * 60 * 1000;

export const STALE_EVENT_MESSAGE = "Hub menolak event: jam sistem melenceng lebih dari 5 menit";

export function warnOnce(home: string, kind: string, message: string, now: Date): void {
  try {
    const dir = join(home, ".ngantor");
    mkdirSync(dir, { recursive: true });
    const stampFile = join(dir, "warned.json");
    let stamps: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(readFileSync(stampFile, "utf8"));
      if (typeof parsed === "object" && parsed !== null) {
        stamps = parsed as Record<string, unknown>;
      }
    } catch {
      stamps = {};
    }
    const last = stamps[kind];
    const nowMs = now.getTime();
    if (typeof last === "number" && nowMs - last >= 0 && nowMs - last < WARN_INTERVAL_MS) return;
    stamps[kind] = nowMs;
    writeFileSync(stampFile, JSON.stringify(stamps));
    appendFileSync(join(dir, "hook.log"), `${now.toISOString()} ${kind} ${message}\n`);
  } catch {
    // Logging must never affect the agent; a broken home directory just means no warning.
  }
}
