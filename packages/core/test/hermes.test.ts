import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/auth";
import { parseEvent } from "../src/event";
import {
  HERMES_MIN_SECRET_CHARS,
  hermesIpKey,
  isHermesHost,
  mapHermes,
  verifyHermesSignature,
} from "../src/hermes";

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

const ev = async (over: Record<string, unknown> = {}) => {
  const r = await mapHermes(p(over));
  if (r.kind !== "event") throw new Error(`expected event, got ${r.kind}`);
  return r.event;
};

const hid = async (profile: string) => `hermes:${(await sha256Hex(profile)).slice(0, 12)}`;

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
    it(`${hook} -> ${kind}${activity ? `/${activity}` : ""}`, async () => {
      const e = await ev({ hook_event_name: hook });
      expect(e.kind).toBe(kind);
      expect(e.activity).toBe(activity);
      expect(e.source).toBe("hermes");
      expect(e.agentId).toBe(await hid("default"));
      expect(e.parentId).toBeNull();
      expect(e.label).toEqual({ name: "Hermes", project: "proj" });
      expect(e.v).toBe(1);
      expect(e.ts).toBe("2026-12-06T10:00:00Z");
    });
  }

  for (const hook of ["post_tool_call", "post_llm_call", "on_banana"]) {
    it(`${hook} is ignored`, async () => {
      expect(await mapHermes(p({ hook_event_name: hook }))).toEqual({ kind: "ignored" });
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
    it(`${tool} -> ${activity}`, async () => {
      const e = await ev({ hook_event_name: "pre_tool_call", tool_name: tool });
      expect(e.kind).toBe("activity");
      expect(e.activity).toBe(activity);
    });
  }
});

describe("mapHermes fields", () => {
  it("hashes the profile into agentId and keeps it in the label", async () => {
    const e = await ev({ profile: "work" });
    expect(e.agentId).toBe(await hid("work"));
    expect(e.agentId).toMatch(/^hermes:[0-9a-f]{12}$/);
    expect(e.agentId).not.toContain("work");
    expect(e.label.name).toBe("Hermes · work");
  });

  it("bounds a 300-char profile", async () => {
    const e = await ev({ profile: "a".repeat(300) });
    expect(e.agentId).toMatch(/^hermes:[0-9a-f]{12}$/);
    expect(Array.from(e.label.name).length).toBeLessThanOrEqual(64 + "Hermes · ".length);
  });

  it("strips control chars from the profile", async () => {
    const e = await ev({ profile: "wo\nrk\u0000" });
    expect(e.agentId).toBe(await hid("work"));
    expect(e.label.name).toBe("Hermes · work");
  });

  it("trims the profile", async () => {
    const e = await ev({ profile: "  work\t" });
    expect(e.agentId).toBe(await hid("work"));
    expect(e.label.name).toBe("Hermes · work");
  });

  it("keeps a 64-emoji profile valid for parseEvent", async () => {
    const e = await ev({ profile: "😀".repeat(64) });
    expect(e.agentId).toMatch(/^hermes:[0-9a-f]{12}$/);
    const r = parseEvent(e, new Date("2026-12-06T10:00:00Z"));
    expect(r.ok).toBe(true);
  });

  it("keeps a ../ profile out of the id", async () => {
    const e = await ev({ profile: "../x" });
    expect(e.agentId).toBe(await hid("../x"));
    expect(parseEvent(e, new Date("2026-12-06T10:00:00Z")).ok).toBe(true);
  });

  it("strips control chars from the project", async () => {
    expect((await ev({ cwd: "/a/pro\nj\u0000" })).label.project).toBe("proj");
  });

  it("falls back to default for bad, blank or control-only profiles", async () => {
    for (const profile of [42, undefined, "", "\n", "   ", " \t\u0000 "]) {
      const e = await ev({ profile });
      expect(e.agentId).toBe(await hid("default"));
      expect(e.label.name).toBe("Hermes");
    }
  });

  it("omits project without cwd and handles windows paths", async () => {
    expect((await ev({ cwd: undefined })).label.project).toBeUndefined();
    expect((await ev({ cwd: "C:\\x\\proj\\" })).label.project).toBe("proj");
  });
});

describe("mapHermes detail", () => {
  it("keeps only event and tool for tool calls", async () => {
    const e = await ev({
      hook_event_name: "pre_tool_call",
      tool_name: "terminal",
      tool_input: { command: "cat ~/.env token=abc" },
    });
    expect(e.detail).toEqual({ event: "pre_tool_call", tool: "terminal" });
    const s = JSON.stringify(e);
    expect(s).not.toContain("abc");
    expect(s).not.toContain(".env");
  });

  it("keeps only inputKind for human input requests", async () => {
    const e = await ev({
      hook_event_name: "on_human_input_request",
      extra: { kind: "clarify", prompt: "secret q" },
    });
    expect(e.detail).toEqual({ event: "on_human_input_request", inputKind: "clarify" });
    expect(JSON.stringify(e)).not.toContain("secret q");
  });

  it("omits an unknown inputKind", async () => {
    const e = await ev({ hook_event_name: "on_human_input_request", extra: { kind: "nope" } });
    expect(e.detail).toEqual({ event: "on_human_input_request" });
  });

  it("drops an object tool_name and still maps", async () => {
    const e = await ev({ hook_event_name: "pre_tool_call", tool_name: { x: 1 } });
    expect(e.activity).toBe("tool");
    expect(e.detail).toEqual({ event: "pre_tool_call" });
  });

  it("bounds a 10 KB tool_name", async () => {
    const e = await ev({ hook_event_name: "pre_tool_call", tool_name: "z".repeat(10_000) });
    expect(String(e.detail?.tool).length).toBeLessThanOrEqual(64);
  });

  it("masks and cuts the tool name", async () => {
    const e = await ev({ hook_event_name: "pre_tool_call", tool_name: `x${"y".repeat(200)}` });
    expect(String(e.detail?.tool).length).toBeLessThanOrEqual(64);
  });
});

describe("mapHermes invalid input", () => {
  it("rejects non-objects and missing fields", async () => {
    expect(await mapHermes(null)).toEqual({ kind: "invalid" });
    expect(await mapHermes([])).toEqual({ kind: "invalid" });
    expect(await mapHermes({})).toEqual({ kind: "invalid" });
    expect(await mapHermes(p({ timestamp: undefined }))).toEqual({ kind: "invalid" });
    expect(await mapHermes(p({ timestamp: 5 }))).toEqual({ kind: "invalid" });
  });

  it("does not throw on string extra", async () => {
    await expect(
      mapHermes(p({ hook_event_name: "on_human_input_request", extra: "x" })),
    ).resolves.toBeDefined();
    expect((await ev({ hook_event_name: "on_human_input_request", extra: "x" })).kind).toBe(
      "waiting",
    );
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

  it("minimum secret length is 32", async () => {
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

describe("mapHermes origin", () => {
  const SECRET = "s".repeat(40);

  it("separates the same profile on different hosts", async () => {
    const a = await mapHermes(p(), { host: "prohost" });
    const b = await mapHermes(p(), { host: "srv1" });
    if (a.kind !== "event" || b.kind !== "event") throw new Error("expected events");
    expect(a.event.agentId).not.toBe(b.event.agentId);
    expect(a.event.agentId).not.toBe(await hid("default"));
    expect(a.event.agentId).toMatch(/^hermes:[0-9a-f]{12}$/);
    expect(a.event.agentId).not.toContain("prohost");
  });

  it("names a host's default profile 'Hermes · host' and others 'Hermes · host/profile'", async () => {
    const d = await mapHermes(p(), { host: "prohost" });
    const w = await mapHermes(p({ profile: "bot2" }), { host: "srv1" });
    if (d.kind !== "event" || w.kind !== "event") throw new Error("expected events");
    expect(d.event.label.name).toBe("Hermes · prohost");
    expect(w.event.label.name).toBe("Hermes · srv1/bot2");
  });

  it("keeps ids stable for the same host and profile", async () => {
    const a = await mapHermes(p({ profile: "bot2" }), { host: "srv1" });
    const b = await mapHermes(p({ profile: "bot2", hook_event_name: "pre_llm_call" }), {
      host: "srv1",
    });
    if (a.kind !== "event" || b.kind !== "event") throw new Error("expected events");
    expect(a.event.agentId).toBe(b.event.agentId);
  });

  it("separates by ip key and shows only a 4-char tag of it", async () => {
    const k1 = await hermesIpKey("203.0.113.7", SECRET);
    const k2 = await hermesIpKey("2001:db8::1", SECRET);
    const a = await mapHermes(p(), { ipKey: k1 });
    const b = await mapHermes(p(), { ipKey: k2 });
    if (a.kind !== "event" || b.kind !== "event") throw new Error("expected events");
    expect(a.event.agentId).not.toBe(b.event.agentId);
    expect(a.event.label.name).toBe(`Hermes · ip-${k1.slice(0, 4)}`);
    const json = JSON.stringify(a.event);
    expect(json).not.toContain("203.0.113.7");
    expect(json).not.toContain(k1);
  });

  it("does not let a host collide with an ip key of the same text", async () => {
    const k = await hermesIpKey("203.0.113.7", SECRET);
    const a = await mapHermes(p(), { ipKey: k });
    const b = await mapHermes(p(), { host: k });
    if (a.kind !== "event" || b.kind !== "event") throw new Error("expected events");
    expect(a.event.agentId).not.toBe(b.event.agentId);
  });

  it("passes parseEvent with the longest host and profile", async () => {
    const r = await mapHermes(p({ profile: "😀".repeat(64) }), { host: "a".repeat(24) });
    if (r.kind !== "event") throw new Error("expected event");
    expect(parseEvent(r.event, new Date("2026-12-06T10:00:01Z")).ok).toBe(true);
  });
});

describe("hermesIpKey", () => {
  it("is keyed by the secret, stable, and hex", async () => {
    const a = await hermesIpKey("203.0.113.7", "a".repeat(40));
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(await hermesIpKey("203.0.113.7", "a".repeat(40))).toBe(a);
    expect(await hermesIpKey("203.0.113.7", "b".repeat(40))).not.toBe(a);
    expect(a).not.toBe((await sha256Hex("203.0.113.7")).slice(0, 16));
  });
});

describe("isHermesHost", () => {
  it("accepts lowercase letters, digits and dashes up to 24 chars", () => {
    for (const h of ["prohost", "srv1", "a", "my-box-2", "a".repeat(24)])
      expect(isHermesHost(h)).toBe(true);
    for (const h of ["", "A", "pro host", "a/b", "ip.1", "a".repeat(25), "ünï"]) {
      expect(isHermesHost(h)).toBe(false);
    }
  });
});
