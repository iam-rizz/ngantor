import { sha256Hex } from "./auth";
import type { Activity, NgantorEvent } from "./event";
import { maskSecrets } from "./secrets";

export type DetailLevel = "none" | "basic" | "full";

const ID_HEX_CHARS = 16;
const COMMAND_MAX = 120;
const DESCRIPTION_MAX = 200;
// Keeps a long query or URL from pushing detail past the 2 KB event limit, which would drop it entirely.
const TARGET_MAX = 500;
const SUBAGENT_NAME_PREFIX = "Asisten · ";

const CODING = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const RESEARCH = ["Read", "Grep", "Glob", "WebSearch", "WebFetch"];
const DELEGATE = ["Agent", "Task"];

type Payload = Record<string, unknown>;

const isRecord = (x: unknown): x is Payload =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown): string | undefined =>
  typeof x === "string" && x.length > 0 ? x : undefined;
const cut = (s: string, max: number) => Array.from(s).slice(0, max).join("");
// Cut before masking so the 1 s hook budget cannot be eaten by a huge command, then cut again to the final cap.
const safe = (s: string, max: number) => cut(maskSecrets(cut(s, max * 2)), max);

const segments = (p: string) =>
  p
    .replace(/\\/g, "/")
    .split("/")
    .filter((x) => x.length > 0);
const baseName = (p: string) => segments(p).pop();

function relativeTo(cwd: string | undefined, path: string): string {
  const p = path.replace(/\\/g, "/");
  const isAbsolute = p.startsWith("/") || /^[A-Za-z]:\//.test(p);
  const root = cwd?.replace(/\\/g, "/").replace(/\/+$/, "");
  let rel = p;
  if (isAbsolute) {
    rel = root && p.startsWith(`${root}/`) ? p.slice(root.length + 1) : (baseName(p) ?? p);
  }
  return rel.split("/").includes("..") ? (baseName(rel) ?? rel) : rel;
}

function targetOf(tool: string, input: Payload, cwd: string | undefined): string | undefined {
  const file = str(input.file_path) ?? str(input.notebook_path);
  if (file) return safe(relativeTo(cwd, file), TARGET_MAX);
  if (tool === "Bash") {
    const c = str(input.command);
    return c ? safe(c, COMMAND_MAX) : undefined;
  }
  const other = str(input.pattern) ?? str(input.query) ?? str(input.url);
  return other ? safe(other, TARGET_MAX) : undefined;
}

function activityFor(tool: string): Activity {
  if (CODING.includes(tool)) return "coding";
  if (RESEARCH.includes(tool)) return "research";
  if (tool === "Bash") return "command";
  return "tool";
}

export async function mapClaudeCodeHook(
  payload: unknown,
  opts: { detail: DetailLevel; now: Date },
): Promise<NgantorEvent | null> {
  if (!isRecord(payload)) return null;
  const hook = str(payload.hook_event_name);
  const sessionId = str(payload.session_id);
  if (!hook || !sessionId) return null;

  const cwd = str(payload.cwd);
  const project = cwd ? baseName(cwd) : undefined;
  const parentAgentId = `cc:${(await sha256Hex(sessionId)).slice(0, ID_HEX_CHARS)}`;
  const parentLabel: NgantorEvent["label"] = { name: "Claude" };
  if (project) parentLabel.project = project;

  const subagentId = str(payload.agent_id);
  const subagentType = str(payload.agent_type);
  const childLabel: NgantorEvent["label"] = {
    name: `${SUBAGENT_NAME_PREFIX}${subagentType ?? "Agent"}`,
  };
  if (project) childLabel.project = project;

  const make = (
    kind: NgantorEvent["kind"],
    over: { activity?: Activity; detail?: Record<string, unknown>; child?: boolean } = {},
  ): NgantorEvent => {
    const child = over.child === true && subagentId !== undefined;
    const ev: NgantorEvent = {
      v: 1,
      source: "claude-code",
      agentId: child ? `${parentAgentId}:${subagentId}` : parentAgentId,
      parentId: child ? parentAgentId : null,
      kind,
      label: child ? childLabel : parentLabel,
      ts: opts.now.toISOString(),
    };
    if (over.activity) ev.activity = over.activity;
    if (over.detail && opts.detail !== "none") ev.detail = over.detail;
    return ev;
  };

  switch (hook) {
    case "SessionStart":
      return make("session.start");
    case "SessionEnd":
      return make("session.end");
    case "Stop":
      return make("activity", { activity: "active" });
    case "Notification":
      return make("waiting");
    case "SubagentStart":
    case "SubagentStop": {
      if (!subagentId) return null;
      const detail = subagentType ? { tool: "Agent", target: subagentType } : undefined;
      return make(hook === "SubagentStart" ? "subagent.start" : "subagent.end", {
        child: true,
        ...(detail ? { detail } : {}),
      });
    }
    case "PreToolUse":
    case "PostToolUseFailure": {
      const tool = str(payload.tool_name);
      if (!tool) return null;
      if (DELEGATE.includes(tool)) return null;
      const input = isRecord(payload.tool_input) ? payload.tool_input : {};
      const detail: Record<string, unknown> = { tool };
      if (hook === "PostToolUseFailure") {
        // The error text is stderr, i.e. command output, so only the exit code leaves the machine.
        const code = /^Exit code (\d+)/.exec(str(payload.error) ?? "");
        if (code) detail.exitCode = Number(code[1]);
      } else {
        const target = targetOf(tool, input, cwd);
        if (target) detail.target = target;
      }
      const description = str(input.description);
      if (opts.detail === "full" && tool === "Bash" && description)
        detail.description = safe(description, DESCRIPTION_MAX);
      const child = subagentId !== undefined;
      return hook === "PreToolUse"
        ? make("activity", { activity: activityFor(tool), detail, child })
        : make("error", { detail, child });
    }
    default:
      return null;
  }
}
