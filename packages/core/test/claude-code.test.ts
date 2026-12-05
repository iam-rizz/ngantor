import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mapClaudeCodeHook } from "../src/claude-code";
import type { NgantorEvent } from "../src/event";
import { parseEvent } from "../src/event";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "claude-code");
const NOW = new Date("2026-12-05T10:00:00Z");
const fx = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
const map = (payload: unknown, detail: "none" | "basic" | "full" = "basic") =>
  mapClaudeCodeHook(payload, { detail, now: NOW });
const must = async (payload: unknown, detail: "none" | "basic" | "full" = "basic") => {
  const ev = await map(payload, detail);
  if (!ev) throw new Error("expected an event");
  return ev;
};

describe("mapClaudeCodeHook mapping table", () => {
  it("SessionStart -> session.start with label", async () => {
    const ev = await must(fx("SessionStart-startup"));
    expect(ev).toMatchObject({
      v: 1,
      source: "claude-code",
      kind: "session.start",
      parentId: null,
      label: { name: "Claude", project: "project" },
      ts: NOW.toISOString(),
    });
    expect(ev.agentId).toMatch(/^cc:[0-9a-f]{16}$/);
  });

  it("SessionEnd -> session.end", async () => {
    expect((await must(fx("SessionEnd-other"))).kind).toBe("session.end");
  });

  it("Edit/Write/MultiEdit/NotebookEdit -> coding", async () => {
    for (const tool_name of ["Edit", "Write", "MultiEdit", "NotebookEdit"]) {
      const ev = await must({ ...fx("PreToolUse-edit"), tool_name });
      expect(ev).toMatchObject({ kind: "activity", activity: "coding" });
    }
  });

  it("Read/Grep/Glob/WebSearch/WebFetch -> research", async () => {
    for (const tool_name of ["Read", "Grep", "Glob", "WebSearch", "WebFetch"]) {
      const ev = await must({ ...fx("PreToolUse-read"), tool_name });
      expect(ev).toMatchObject({ kind: "activity", activity: "research" });
    }
  });

  it("Bash -> command", async () => {
    expect(await must(fx("PreToolUse-bash"))).toMatchObject({
      kind: "activity",
      activity: "command",
    });
  });

  it("other tool -> tool", async () => {
    expect(await must({ ...fx("PreToolUse-read"), tool_name: "TodoWrite" })).toMatchObject({
      kind: "activity",
      activity: "tool",
    });
  });

  it("Notification -> waiting", async () => {
    expect((await must(fx("Notification-permission-prompt"))).kind).toBe("waiting");
  });

  it("Stop -> active", async () => {
    expect(await must(fx("Stop-end-turn"))).toMatchObject({ kind: "activity", activity: "active" });
  });

  it("successful PostToolUse maps to null", async () => {
    for (const n of ["PostToolUse-edit", "PostToolUse-read", "PostToolUse-read-in-subagent"]) {
      expect(await map(fx(n))).toBeNull();
    }
  });

  it("unknown hook maps to null", async () => {
    expect(await map({ ...fx("SessionStart-startup"), hook_event_name: "PreCompact" })).toBeNull();
  });
});

describe("agent ids", () => {
  it("same session_id gives same agentId and never embeds the raw session id", async () => {
    const a = await must(fx("PreToolUse-read"));
    const b = await must(fx("SessionStart-startup"));
    expect(a.agentId).toBe(b.agentId);
    expect(JSON.stringify(a)).not.toContain(fx("SessionStart-startup").session_id as string);
  });

  it("different sessions get different ids", async () => {
    const a = await must(fx("PreToolUse-read"));
    const b = await must({ ...fx("PreToolUse-read"), session_id: "other" });
    expect(a.agentId).not.toBe(b.agentId);
  });
});

describe("detail levels", () => {
  it("detail none sends no detail", async () => {
    const ev = await must(fx("PreToolUse-edit"), "none");
    expect(ev.detail).toBeUndefined();
    expect("detail" in ev).toBe(false);
  });

  it("basic makes path relative to cwd", async () => {
    expect((await must(fx("PreToolUse-edit"))).detail).toEqual({ tool: "Edit", target: "a.txt" });
    const nested = {
      ...fx("PreToolUse-edit"),
      tool_input: { file_path: "/home/user/project/src/x/b.ts" },
    };
    expect((await must(nested)).detail).toEqual({ tool: "Edit", target: "src/x/b.ts" });
  });

  it("path outside cwd keeps only the file name", async () => {
    const p = { ...fx("PreToolUse-read"), tool_input: { file_path: "/etc/secrets/prod.env" } };
    expect((await must(p)).detail).toEqual({ tool: "Read", target: "prod.env" });
    const win = {
      ...fx("PreToolUse-read"),
      cwd: "C:\\work\\proj",
      tool_input: { file_path: "C:\\other\\dir\\f.txt" },
    };
    expect((await must(win)).detail).toEqual({ tool: "Read", target: "f.txt" });
    const winIn = { ...win, tool_input: { file_path: "C:\\work\\proj\\src\\f.txt" } };
    expect((await must(winIn)).detail).toEqual({ tool: "Read", target: "src/f.txt" });
  });

  it("search pattern, query and url pass as is", async () => {
    const g = { ...fx("PreToolUse-read"), tool_name: "Grep", tool_input: { pattern: "foo.*bar" } };
    expect((await must(g)).detail).toEqual({ tool: "Grep", target: "foo.*bar" });
    const s = { ...fx("PreToolUse-read"), tool_name: "WebSearch", tool_input: { query: "kotlin" } };
    expect((await must(s)).detail).toEqual({ tool: "WebSearch", target: "kotlin" });
    const f = {
      ...fx("PreToolUse-read"),
      tool_name: "WebFetch",
      tool_input: { url: "https://a.b/c" },
    };
    expect((await must(f)).detail).toEqual({ tool: "WebFetch", target: "https://a.b/c" });
  });

  it("bash command truncated to 120 and masked", async () => {
    const long = `echo ${"x".repeat(300)}`;
    const p = { ...fx("PreToolUse-bash"), tool_input: { command: long } };
    const target = (await must(p)).detail?.target as string;
    expect(Array.from(target)).toHaveLength(120);
    const sec = { ...fx("PreToolUse-bash"), tool_input: { command: "GITHUB_TOKEN=ghp_x curl y" } };
    const json = JSON.stringify(await must(sec, "full"));
    expect(json).not.toContain("ghp_x");
    expect(json).toContain("***");
  });

  it("full adds masked description cut to 200", async () => {
    const p = {
      ...fx("PreToolUse-bash"),
      tool_input: { command: "ls", description: `API_KEY=abc ${"d".repeat(400)}` },
    };
    const ev = await must(p, "full");
    const d = ev.detail?.description as string;
    expect(Array.from(d).length).toBeLessThanOrEqual(200);
    expect(d).not.toContain("abc");
    expect((await must(p, "basic")).detail).not.toHaveProperty("description");
  });

  it("relative path with .. keeps only the file name", async () => {
    const p = { ...fx("PreToolUse-read"), tool_input: { file_path: "../../etc/passwd" } };
    expect((await must(p)).detail).toEqual({ tool: "Read", target: "passwd" });
  });

  it("absolute path inside cwd with .. keeps only the file name", async () => {
    const p = {
      ...fx("PreToolUse-read"),
      cwd: "/proj",
      tool_input: { file_path: "/proj/../../etc/passwd" },
    };
    expect((await must(p)).detail).toEqual({ tool: "Read", target: "passwd" });
  });

  it("adversarial long command stays fast", async () => {
    const p = { ...fx("PreToolUse-bash"), tool_input: { command: "--token".repeat(3000) } };
    const t0 = performance.now();
    await must(p, "full");
    expect(performance.now() - t0).toBeLessThan(100);
  });

  it("masks credentials in urls", async () => {
    const f = {
      ...fx("PreToolUse-read"),
      tool_name: "WebFetch",
      tool_input: { url: "https://user:s3cretpass@github.com/x/y" },
    };
    expect((await must(f)).detail).toEqual({
      tool: "WebFetch",
      target: "https://***@github.com/x/y",
    });
  });

  it("full description only for Bash", async () => {
    const r = {
      ...fx("PreToolUse-read"),
      tool_input: { file_path: "/home/user/project/a", description: "d" },
    };
    expect((await must(r, "full")).detail).not.toHaveProperty("description");
  });

  it("never copies tool_response or file content", async () => {
    const marker = "TOP-SECRET-MARKER-123";
    const payload = {
      ...fx("PreToolUse-edit"),
      tool_name: "Write",
      tool_input: { file_path: "/home/user/project/a.txt", content: marker },
      tool_response: { file: { content: marker } },
      prompt: marker,
    };
    for (const level of ["none", "basic", "full"] as const) {
      expect(JSON.stringify(await must(payload, level))).not.toContain(marker);
    }
  });
});

describe("failures", () => {
  it("failed tool maps to error", async () => {
    const ev = await must(fx("PostToolUseFailure-bash"));
    expect(ev).toMatchObject({ kind: "error", parentId: null });
    expect(ev.detail).toEqual({ tool: "Bash", exitCode: 2 });
  });

  it("never sends error text, only the exit code", async () => {
    for (const level of ["basic", "full"] as const) {
      const ev = await must(fx("PostToolUseFailure-bash"), level);
      expect(ev.detail).toEqual({
        tool: "Bash",
        exitCode: 2,
        ...(level === "full" ? { description: expect.any(String) } : {}),
      });
      const json = JSON.stringify(ev);
      expect(json).not.toContain("/nope");
      expect(json).not.toContain("cannot access");
    }
    const noCode = { ...fx("PostToolUseFailure-bash"), error: "boom: secret stderr" };
    expect((await must(noCode)).detail).toEqual({ tool: "Bash" });
    expect((await must(fx("PostToolUseFailure-bash"), "none")).detail).toBeUndefined();
  });
});

describe("subagents", () => {
  it("subagent start and end share agentId", async () => {
    const start = await must(fx("SubagentStart-explore"));
    const end = await must(fx("SubagentStop-explore"));
    const parent = await must(fx("SessionStart-startup"));
    expect(start).toMatchObject({
      kind: "subagent.start",
      parentId: parent.agentId,
      label: { name: "Asisten · Explore", project: "project" },
    });
    expect(start.agentId).toBe(`${parent.agentId}:a151f2f9ac96042ce`);
    expect(end.kind).toBe("subagent.end");
    expect(end.agentId).toBe(start.agentId);
    expect(end.parentId).toBe(parent.agentId);
  });

  it("two parallel subagents get distinct ids", async () => {
    const a = await must(fx("SubagentStart-explore"));
    const b = await must({ ...fx("SubagentStart-explore"), agent_id: "a2222222222222222" });
    const stopB = await must({ ...fx("SubagentStop-explore"), agent_id: "a2222222222222222" });
    expect(a.agentId).not.toBe(b.agentId);
    expect(stopB.agentId).toBe(b.agentId);
  });

  it("Agent and Task tool hooks on the parent map to null", async () => {
    for (const n of ["PreToolUse-agent", "PostToolUse-agent", "PostToolUse-agent-async"]) {
      expect(await map(fx(n))).toBeNull();
    }
    expect(await map({ ...fx("PreToolUse-agent"), tool_name: "Task" })).toBeNull();
  });

  it("tool hooks inside a subagent go to the child, never the parent", async () => {
    const ev = await must(fx("PreToolUse-read-in-subagent"));
    const parent = await must(fx("PreToolUse-read"));
    expect(ev.agentId).toBe(`${parent.agentId}:a151f2f9ac96042ce`);
    expect(ev.parentId).toBe(parent.agentId);
    expect(ev.label.name).toBe("Asisten · Explore");
    expect(ev).toMatchObject({ kind: "activity", activity: "research" });
    const fail = await must({
      ...fx("PostToolUseFailure-bash"),
      agent_id: "a151f2f9ac96042ce",
      agent_type: "Explore",
    });
    expect(fail).toMatchObject({ kind: "error", agentId: ev.agentId, parentId: parent.agentId });
  });
});

describe("malformed payloads", () => {
  it("returns null", async () => {
    for (const bad of [null, "x", {}, 42, [], { hook_event_name: "Stop" }]) {
      expect(await map(bad)).toBeNull();
    }
    expect(await map({ ...fx("PreToolUse-read"), tool_name: undefined })).toBeNull();
    expect(await map({ ...fx("SubagentStart-explore"), agent_id: undefined })).toBeNull();
  });
});

describe("contract with parseEvent", () => {
  it("every fixture maps to null or a valid event", async () => {
    const { readdirSync } = await import("node:fs");
    const events: NgantorEvent[] = [];
    for (const f of readdirSync(dir)) {
      const payload = JSON.parse(readFileSync(join(dir, f), "utf8"));
      for (const level of ["none", "basic", "full"] as const) {
        const ev = await map(payload, level);
        if (!ev) continue;
        const r = parseEvent(ev, NOW);
        expect(r.ok, `${f} (${level})`).toBe(true);
        if (r.ok) expect(r.warnings).toEqual([]);
        events.push(ev);
      }
    }
    expect(events.length).toBeGreaterThan(10);
  });
});
