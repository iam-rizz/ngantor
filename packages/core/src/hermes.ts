import { sha256Hex } from "./auth";
import { timingSafeEqual } from "./bytes";
import type { Activity, NgantorEvent } from "./event";
import { maskSecrets } from "./secrets";

export type HermesResult =
  | { kind: "event"; event: NgantorEvent }
  | { kind: "ignored" }
  | { kind: "invalid" };

export const HERMES_MIN_SECRET_CHARS = 32;

const FIELD_MAX = 64;
const SIGNATURE_RE = /^sha256=[0-9a-f]{64}$/;
// Cheap filter before a secret is looked up or a body is read.
export const isHermesSignature = (h: string | null): boolean => h !== null && SIGNATURE_RE.test(h);
const INPUT_KINDS = ["sudo", "clarify", "approval"];
const DEFAULT_PROFILE = "default";
const AGENT_ID_PREFIX = "hermes:";
// The id is public, so it carries a hash of the profile rather than the name itself.
const ID_HEX_CHARS = 12;
export const HERMES_NAME = "Hermes";

// Which machine a delivery came from: a host named in the hook URL, or a keyed hash of the sender IP.
export type HermesOrigin = { host: string } | { ipKey: string };

const HOST_RE = /^[a-z0-9-]{1,24}$/;
export const isHermesHost = (h: string): boolean => HOST_RE.test(h);

const IP_KEY_HEX_CHARS = 16;
const IP_TAG_CHARS = 4;

// Keyed with the Hermes secret so the key cannot be reversed by hashing every IPv4 address.
export async function hermesIpKey(ip: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, IP_KEY_HEX_CHARS);
}

type Payload = Record<string, unknown>;

const isRecord = (x: unknown): x is Payload =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown): string | undefined =>
  typeof x === "string" && x.length > 0 ? x : undefined;
const cut = (s: string, max: number) => Array.from(s).slice(0, max).join("");
// Mask before the final cut so the cut cannot split a secret; the pre-cap only bounds work on huge input.
const safe = (s: string, max: number) => cut(maskSecrets(cut(s, max * 4)), max);
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

// Order matters: the first rule with a matching substring wins.
const TOOL_RULES: [string[], Activity][] = [
  [["delegate", "subagent"], "meeting"],
  [["terminal", "shell", "exec", "process", "bash", "command"], "command"],
  [["read", "search", "web", "browser", "fetch", "extract", "crawl", "grep", "list"], "research"],
  [["write", "patch", "edit", "file", "create", "replace"], "coding"],
  [["message", "send"], "message"],
];

function toolActivity(tool: string | undefined): Activity {
  const t = tool?.toLowerCase() ?? "";
  for (const [needles, activity] of TOOL_RULES) {
    if (needles.some((n) => t.includes(n))) return activity;
  }
  return "tool";
}

const lastSegment = (p: string) =>
  p
    .replace(/\\/g, "/")
    .split("/")
    .filter((x) => x.length > 0)
    .pop();

function hermesLabel(where: string | undefined, profile: string): string {
  const own = profile === DEFAULT_PROFILE ? undefined : profile;
  if (where === undefined) return own === undefined ? HERMES_NAME : `${HERMES_NAME} · ${own}`;
  return own === undefined ? `${HERMES_NAME} · ${where}` : `${HERMES_NAME} · ${where}/${own}`;
}

export async function mapHermes(payload: unknown, origin?: HermesOrigin): Promise<HermesResult> {
  if (!isRecord(payload)) return { kind: "invalid" };
  const hook = str(payload.hook_event_name);
  const ts = str(payload.timestamp);
  if (!hook || !ts) return { kind: "invalid" };

  const profile = cut(
    (str(payload.profile) ?? "").replace(CONTROL_CHARS, "").trim(),
    FIELD_MAX,
  ).trimEnd();
  const name = profile.length > 0 ? profile : DEFAULT_PROFILE;
  // Prefixes keep a host and an ip key with the same text apart; "/" cannot occur in either.
  const scope =
    origin === undefined ? undefined : "host" in origin ? `h:${origin.host}` : `i:${origin.ipKey}`;
  const idInput = scope === undefined ? name : `${scope}/${name}`;
  const agentId = `${AGENT_ID_PREFIX}${(await sha256Hex(idInput)).slice(0, ID_HEX_CHARS)}`;
  const where =
    origin === undefined
      ? undefined
      : "host" in origin
        ? origin.host
        : `ip-${origin.ipKey.slice(0, IP_TAG_CHARS)}`;
  const cwd = str(payload.cwd);
  const dir = cwd ? lastSegment(cwd.replace(CONTROL_CHARS, "")) : undefined;
  const label: NgantorEvent["label"] = {
    name: hermesLabel(where, name),
  };
  if (dir) label.project = cut(dir, FIELD_MAX);

  const make = (
    kind: NgantorEvent["kind"],
    activity?: Activity,
    extra: Record<string, string> = {},
  ): HermesResult => {
    const event: NgantorEvent = {
      v: 1,
      source: "hermes",
      agentId,
      parentId: null,
      kind,
      label,
      detail: { event: safe(hook, FIELD_MAX), ...extra },
      ts,
    };
    if (activity) event.activity = activity;
    return { kind: "event", event };
  };

  switch (hook) {
    case "on_session_start":
      return make("session.start");
    case "pre_llm_call":
      return make("activity", "message");
    case "subagent_start":
      return make("activity", "meeting");
    case "subagent_stop":
    case "post_approval_response":
    case "on_human_input_resolved":
    case "on_session_end":
      return make("activity", "active");
    case "pre_approval_request":
      return make("waiting");
    case "on_human_input_request": {
      const kind = isRecord(payload.extra) ? payload.extra.kind : undefined;
      const known = typeof kind === "string" && INPUT_KINDS.includes(kind);
      return make("waiting", undefined, known ? { inputKind: kind } : {});
    }
    case "api_request_error":
      return make("error");
    case "pre_tool_call": {
      const tool = str(payload.tool_name);
      return make("activity", toolActivity(tool), tool ? { tool: safe(tool, FIELD_MAX) } : {});
    }
    default:
      return { kind: "ignored" };
  }
}

export async function verifyHermesSignature(
  body: Uint8Array,
  header: string | null,
  secret: string,
): Promise<boolean> {
  if (secret.length < HERMES_MIN_SECRET_CHARS) return false;
  if (header === null || !SIGNATURE_RE.test(header)) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new Uint8Array(body)));
  const hex = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeEqual(`sha256=${hex}`, header);
}
