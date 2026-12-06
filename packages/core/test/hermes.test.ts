import { describe, expect, it } from "vitest";
import { parseEvent } from "../src/event";
import { HERMES_MIN_SECRET_CHARS, mapHermes, verifyHermesSignature } from "../src/hermes";

const p = (over: Record<string, unknown> = {}) => ({
  hook_event_name: "on_session_start",
  profile: "default",
  tool_name: null,
  tool_input: null,
  session_id: "s1",
  cwd: "/home/u/proj",
  extra: {},
  delivery_id: "d1",
  timestamp: "2026-12-06T10:00:00Z",
  ...over,
});

const ev = (over: Record<string, unknown> = {}) => {
  const r = mapHermes(p(over));
  if (r.kind !== "event") throw new Error(`expected event, got ${r.kind}`);
  return r.event;
};

describe("mapHermes events", () => {
  const rows: [string, string, string | undefined][] = [
    ["on_session_start", "session.start", undefined],
    ["pre_llm_call", "activity", "message"],
    ["subagent_start", "activity", "meeting"],
    ["subagent_stop", "activity", "active"],
    ["post_approval_response", "activity", "active"],
    ["on_human_input_resolved", "activity", "active"],
    ["on_session_end", "activity", "active"],
    ["pre_approval_request", "waiting", undefined],
    ["on_human_input_request", "waiting", undefined],
    ["api_request_error", "error", undefined],
  ];
  for (const [hook, kind, activity] of rows) {
    it(`${hook} -> ${kind}${activity ? `/${activity}` : ""}`, () => {
      const e = ev({ hook_event_name: hook });
      expect(e.kind).toBe(kind);
      expect(e.activity).toBe(activity);
      expect(e.source).toBe("hermes");
      expect(e.agentId).toBe("hermes:default");
      expect(e.parentId).toBeNull();
      expect(e.label).toEqual({ name: "Hermes", project: "proj" });
      expect(e.v).toBe(1);
      expect(e.ts).toBe("2026-12-06T10:00:00Z");
    });
  }

  for (const hook of ["post_tool_call", "post_llm_call", "on_banana"]) {
    it(`${hook} is ignored`, () => {
      expect(mapHermes(p({ hook_event_name: hook }))).toEqual({ kind: "ignored" });
    });
  }
});

describe("mapHermes pre_tool_call", () => {
  const cases: [string | null, string][] = [
    ["terminal", "command"],
    ["execute_code", "command"],
    ["read_file", "research"],
    ["search_files", "research"],
    ["web_search", "research"],
    ["browser_navigate", "research"],
    ["write_file", "coding"],
    ["patch", "coding"],
    ["delegate_task", "meeting"],
    ["send_message", "message"],
    ["vision_analyze", "tool"],
    [null, "tool"],
  ];
  for (const [tool, activity] of cases) {
    it(`${tool} -> ${activity}`, () => {
      const e = ev({ hook_event_name: "pre_tool_call", tool_name: tool });
      expect(e.kind).toBe("activity");
      expect(e.activity).toBe(activity);
    });
  }
});

describe("mapHermes fields", () => {
  it("uses the profile in agentId and label", () => {
    const e = ev({ profile: "work" });
    expect(e.agentId).toBe("hermes:work");
    expect(e.label.name).toBe("Hermes · work");
  });

  it("bounds a 300-char profile", () => {
    expect(ev({ profile: "a".repeat(300) }).agentId.length).toBeLessThanOrEqual(128);
  });

  it("strips control chars from the profile", () => {
    const e = ev({ profile: "wo\nrk\u0000" });
    expect(e.agentId).toBe("hermes:work");
    expect(e.label.name).toBe("Hermes · work");
  });

  it("keeps a 64-emoji profile within parseEvent's agentId limit", () => {
    const e = ev({ profile: "😀".repeat(64) });
    expect(e.agentId.length).toBeLessThanOrEqual(128);
    expect(e.agentId).not.toMatch(/[\ud800-\udbff]$/);
    const r = parseEvent(e, new Date("2026-12-06T10:00:00Z"));
    expect(r.ok).toBe(true);
  });

  it("keeps a ../ profile as a plain id", () => {
    const e = ev({ profile: "../x" });
    expect(e.agentId).toBe("hermes:../x");
    expect(parseEvent(e, new Date("2026-12-06T10:00:00Z")).ok).toBe(true);
  });

  it("strips control chars from the project", () => {
    expect(ev({ cwd: "/a/pro\nj\u0000" }).label.project).toBe("proj");
  });

  it("falls back to default for bad profiles", () => {
    for (const profile of [42, undefined, "", "\n"]) {
      expect(ev({ profile }).agentId).toBe("hermes:default");
    }
  });

  it("omits project without cwd and handles windows paths", () => {
    expect(ev({ cwd: undefined }).label.project).toBeUndefined();
    expect(ev({ cwd: "C:\\x\\proj\\" }).label.project).toBe("proj");
  });
});

describe("mapHermes detail", () => {
  it("keeps only event and tool for tool calls", () => {
    const e = ev({
      hook_event_name: "pre_tool_call",
      tool_name: "terminal",
      tool_input: { command: "cat ~/.env token=abc" },
    });
    expect(e.detail).toEqual({ event: "pre_tool_call", tool: "terminal" });
    const s = JSON.stringify(e);
    expect(s).not.toContain("abc");
    expect(s).not.toContain(".env");
  });

  it("keeps only inputKind for human input requests", () => {
    const e = ev({
      hook_event_name: "on_human_input_request",
      extra: { kind: "clarify", prompt: "secret q" },
    });
    expect(e.detail).toEqual({ event: "on_human_input_request", inputKind: "clarify" });
    expect(JSON.stringify(e)).not.toContain("secret q");
  });

  it("omits an unknown inputKind", () => {
    const e = ev({ hook_event_name: "on_human_input_request", extra: { kind: "nope" } });
    expect(e.detail).toEqual({ event: "on_human_input_request" });
  });

  it("drops an object tool_name and still maps", () => {
    const e = ev({ hook_event_name: "pre_tool_call", tool_name: { x: 1 } });
    expect(e.activity).toBe("tool");
    expect(e.detail).toEqual({ event: "pre_tool_call" });
  });

  it("bounds a 10 KB tool_name", () => {
    const e = ev({ hook_event_name: "pre_tool_call", tool_name: "z".repeat(10_000) });
    expect(String(e.detail?.tool).length).toBeLessThanOrEqual(64);
  });

  it("masks and cuts the tool name", () => {
    const e = ev({ hook_event_name: "pre_tool_call", tool_name: `x${"y".repeat(200)}` });
    expect(String(e.detail?.tool).length).toBeLessThanOrEqual(64);
  });
});

describe("mapHermes invalid input", () => {
  it("rejects non-objects and missing fields", () => {
    expect(mapHermes(null)).toEqual({ kind: "invalid" });
    expect(mapHermes([])).toEqual({ kind: "invalid" });
    expect(mapHermes({})).toEqual({ kind: "invalid" });
    expect(mapHermes(p({ timestamp: undefined }))).toEqual({ kind: "invalid" });
    expect(mapHermes(p({ timestamp: 5 }))).toEqual({ kind: "invalid" });
  });

  it("does not throw on string extra", () => {
    expect(() =>
      mapHermes(p({ hook_event_name: "on_human_input_request", extra: "x" })),
    ).not.toThrow();
    expect(ev({ hook_event_name: "on_human_input_request", extra: "x" }).kind).toBe("waiting");
  });
});

describe("verifyHermesSignature", () => {
  const secret = "s".repeat(HERMES_MIN_SECRET_CHARS);
  const sign = async (body: Uint8Array<ArrayBuffer>, key = secret) => {
    const k = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, body));
    return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  };
  const body = new Uint8Array([0xff, 0xfe, 0x7b]);

  it("minimum secret length is 32", () => {
    expect(HERMES_MIN_SECRET_CHARS).toBe(32);
  });

  it("accepts a good signature over non-UTF-8 bytes", async () => {
    expect(await verifyHermesSignature(body, `sha256=${await sign(body)}`, secret)).toBe(true);
  });

  it("rejects a tampered body", async () => {
    const h = `sha256=${await sign(body)}`;
    expect(await verifyHermesSignature(new Uint8Array([0xff, 0xfe, 0x7c]), h, secret)).toBe(false);
  });

  it("rejects a wrong secret", async () => {
    const h = `sha256=${await sign(body, "t".repeat(32))}`;
    expect(await verifyHermesSignature(body, h, secret)).toBe(false);
  });

  it("returns false, not throw, for short secrets", async () => {
    const h = `sha256=${await sign(body)}`;
    expect(await verifyHermesSignature(body, h, "")).toBe(false);
    expect(await verifyHermesSignature(body, h, "s".repeat(31))).toBe(false);
  });

  it("rejects malformed headers", async () => {
    const hex = await sign(body);
    expect(await verifyHermesSignature(body, `sha256=${hex.toUpperCase()}`, secret)).toBe(false);
    expect(await verifyHermesSignature(body, hex, secret)).toBe(false);
    expect(await verifyHermesSignature(body, null, secret)).toBe(false);
    expect(await verifyHermesSignature(body, `sha256=${hex.slice(2)}`, secret)).toBe(false);
    expect(await verifyHermesSignature(body, `sha256=${hex}00`, secret)).toBe(false);
  });
});
