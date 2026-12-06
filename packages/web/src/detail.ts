import type { ActivityItem, DetailAgent, PublicAgent } from "@ngantor/core";
import { STATUS_LABEL, safeStatus } from "./labels";

const MAX_LEN = 160;
const UNSERIALIZABLE = "[unserializable]";
const SEPARATOR = " · ";

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function truncate(s: string): string {
  return s.length > MAX_LEN ? `${s.slice(0, MAX_LEN - 1)}…` : s;
}

function stringify(v: unknown): string {
  if (typeof v === "string") return v;
  // Objects and arrays must never fall through to String(): that yields "[object Object]".
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    // Circular structures and BigInt make JSON.stringify throw; the feed must keep rendering.
    return UNSERIALIZABLE;
  }
}

export function describeDetail(detail: Record<string, unknown> | undefined): string {
  if (!isRecord(detail)) return "";
  const keys = Object.keys(detail);
  if (keys.length === 0) return "";
  const { tool, target, exitCode } = detail;
  if (
    typeof tool === "string" &&
    keys.every((k) => k === "tool" || k === "target" || k === "exitCode")
  ) {
    if (typeof exitCode === "number" && exitCode !== 0 && target === undefined) {
      return truncate(`${tool} gagal (exit ${exitCode})`);
    }
    if (typeof target === "string" && exitCode === undefined) return truncate(`${tool} ${target}`);
    if (target === undefined && (exitCode === undefined || exitCode === 0)) return truncate(tool);
  }
  return truncate(keys.map((k) => `${k}: ${stringify(detail[k])}`).join(SEPARATOR));
}

const KIND_TEXT: Record<string, string> = {
  "session.start": "datang",
  "session.end": "pulang",
  "subagent.start": "memanggil asisten",
  "subagent.end": "asisten selesai",
};

export function feedText(item: ActivityItem): string {
  const text = describeDetail(item.detail);
  if (text !== "") return text;
  const fixed = Object.hasOwn(KIND_TEXT, item.kind) ? KIND_TEXT[item.kind] : undefined;
  if (fixed !== undefined) return fixed;
  const status =
    item.kind === "activity" ? safeStatus(item.activity ?? "active") : safeStatus(item.kind);
  return STATUS_LABEL[status].toLowerCase();
}

export function sourceLabel(a: DetailAgent, parent?: PublicAgent): string {
  if (a.parentId !== null) return `Subagent dari ${parent?.name ?? "agent lain"}`;
  if (a.source === "claude-code") return "Claude Code · hooks";
  if (a.source === "hermes") return "Hermes Agent · webhook";
  return "Agent lain · HTTP";
}
