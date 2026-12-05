export type Source = "claude-code" | "hermes" | "generic";
export type Kind =
  | "session.start"
  | "session.end"
  | "activity"
  | "waiting"
  | "error"
  | "subagent.start"
  | "subagent.end";
export type Activity =
  | "coding"
  | "research"
  | "command"
  | "meeting"
  | "message"
  | "tool"
  | "active";

export interface NgantorEvent {
  v: 1;
  source: Source;
  agentId: string;
  parentId: string | null;
  kind: Kind;
  activity?: Activity;
  label: { name: string; project?: string };
  detail?: Record<string, unknown>;
  ts: string;
}

export type ParseResult =
  | { ok: true; event: NgantorEvent; warnings: string[] }
  | { ok: false; error: "invalid" | "stale_event" | "unsupported_version" };

export const MAX_DETAIL_BYTES = 2048;
export const MAX_SKEW_MS = 300_000;
const MAX_LABEL_CHARS = 64;

const SOURCES: readonly Source[] = ["claude-code", "hermes", "generic"];
const KINDS: readonly Kind[] = [
  "session.start",
  "session.end",
  "activity",
  "waiting",
  "error",
  "subagent.start",
  "subagent.end",
];
const ACTIVITIES: readonly Activity[] = [
  "coding",
  "research",
  "command",
  "meeting",
  "message",
  "tool",
  "active",
];

const invalid = { ok: false, error: "invalid" } as const;

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

const oneOf = <T extends string>(list: readonly T[], x: unknown): x is T =>
  typeof x === "string" && (list as readonly string[]).includes(x);

const nonEmpty = (x: unknown): x is string => typeof x === "string" && x.length > 0;

const MAX_AGENT_ID_CHARS = 128;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const validAgentId = (x: unknown): x is string =>
  nonEmpty(x) && x.length <= MAX_AGENT_ID_CHARS && !CONTROL_CHARS.test(x);

const trimLabel = (s: string) => Array.from(s).slice(0, MAX_LABEL_CHARS).join("");

export function parseEvent(input: unknown, now: Date): ParseResult {
  if (!isRecord(input)) return invalid;
  if (typeof input.v !== "number") return invalid;
  if (input.v !== 1) return { ok: false, error: "unsupported_version" };
  if (!validAgentId(input.agentId)) return invalid;
  if (!isRecord(input.label) || !nonEmpty(input.label.name)) return invalid;
  if (typeof input.ts !== "string") return invalid;
  const tsMs = Date.parse(input.ts);
  if (Number.isNaN(tsMs)) return invalid;
  if (Math.abs(tsMs - now.getTime()) > MAX_SKEW_MS) return { ok: false, error: "stale_event" };

  const warnings: string[] = [];
  const source: Source = oneOf(SOURCES, input.source) ? input.source : "generic";
  // A bad parentId is rejected rather than dropped: dropping it would seat an assistant at a desk.
  const hasParent =
    input.parentId !== undefined && input.parentId !== null && input.parentId !== "";
  if (hasParent && !validAgentId(input.parentId)) return invalid;
  const parentId = hasParent ? (input.parentId as string) : null;

  let kind: Kind;
  let activity: Activity | undefined;
  if (oneOf(KINDS, input.kind)) {
    kind = input.kind;
    if (kind === "activity") {
      activity = oneOf(ACTIVITIES, input.activity) ? input.activity : "active";
    }
  } else {
    kind = "activity";
    activity = "active";
    warnings.push("unknown_kind");
  }

  const label: NgantorEvent["label"] = { name: trimLabel(input.label.name) };
  if (typeof input.label.project === "string" && input.label.project.length > 0) {
    label.project = trimLabel(input.label.project);
  }

  const event: NgantorEvent = {
    v: 1,
    source,
    agentId: input.agentId,
    parentId,
    kind,
    label,
    ts: input.ts,
  };
  if (activity) event.activity = activity;

  if (input.detail !== undefined) {
    if (!isRecord(input.detail)) return invalid;
    if (new TextEncoder().encode(JSON.stringify(input.detail)).length > MAX_DETAIL_BYTES) {
      warnings.push("detail_too_large");
    } else {
      event.detail = input.detail;
    }
  }
  return { ok: true, event, warnings };
}
