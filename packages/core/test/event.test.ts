import { describe, expect, it } from "vitest";
import { MAX_DETAIL_BYTES, MAX_SKEW_MS, parseEvent } from "../src/index";

const now = new Date("2026-12-05T16:40:12Z");

const base = () => ({
  v: 1,
  source: "claude-code",
  agentId: "cc:7f3a",
  parentId: null,
  kind: "activity",
  activity: "coding",
  label: { name: "Claude", project: "virtual-office" },
  detail: { tool: "Edit", target: "src/office/map.ts" },
  ts: now.toISOString(),
});

const at = (offsetMs: number) => ({
  ...base(),
  ts: new Date(now.getTime() + offsetMs).toISOString(),
});

describe("parseEvent", () => {
  it("exposes limits", () => {
    expect(MAX_DETAIL_BYTES).toBe(2048);
    expect(MAX_SKEW_MS).toBe(300_000);
  });

  it("accepts a valid event", () => {
    const input = base();
    const r = parseEvent(input, now);
    expect(r).toEqual({ ok: true, event: input, warnings: [] });
  });

  it("rejects stale event", () => {
    expect(parseEvent(at(-301_000), now)).toEqual({ ok: false, error: "stale_event" });
    expect(parseEvent(at(301_000), now)).toEqual({ ok: false, error: "stale_event" });
    expect(parseEvent(at(-299_000), now).ok).toBe(true);
  });

  it("rejects unsupported version", () => {
    expect(parseEvent({ ...base(), v: 2 }, now)).toEqual({
      ok: false,
      error: "unsupported_version",
    });
  });

  it("rejects missing agentId or label.name", () => {
    const { agentId: _a, ...noAgent } = base();
    expect(parseEvent(noAgent, now)).toEqual({ ok: false, error: "invalid" });
    expect(parseEvent({ ...base(), label: {} }, now)).toEqual({ ok: false, error: "invalid" });
    expect(parseEvent({ ...base(), label: { name: "" } }, now)).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(parseEvent(null, now)).toEqual({ ok: false, error: "invalid" });
    expect(parseEvent({ ...base(), ts: "nope" }, now)).toEqual({ ok: false, error: "invalid" });
  });

  it("unknown kind becomes activity active", () => {
    const r = parseEvent({ ...base(), kind: "dance", activity: undefined }, now);
    expect(r.ok && r.event.kind).toBe("activity");
    expect(r.ok && r.event.activity).toBe("active");
  });

  it("unknown activity becomes active", () => {
    const r = parseEvent({ ...base(), activity: "juggling" }, now);
    expect(r.ok && r.event.activity).toBe("active");
  });

  it("drops oversized detail but keeps event", () => {
    const detail = { s: "x".repeat(2049 - JSON.stringify({ s: "" }).length) };
    expect(new TextEncoder().encode(JSON.stringify(detail)).length).toBe(2049);
    const r = parseEvent({ ...base(), detail }, now);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.event.detail).toBeUndefined();
      expect(r.warnings).toContain("detail_too_large");
    }
  });

  it("trims label strings", () => {
    const r = parseEvent(
      { ...base(), label: { name: "n".repeat(100), project: "p".repeat(100) } },
      now,
    );
    expect(r.ok && r.event.label.name).toBe("n".repeat(64));
    expect(r.ok && r.event.label.project).toBe("p".repeat(64));
  });

  it.each([
    ["too long", "a".repeat(129)],
    ["newline", "cc:1\nforged"],
    ["NUL", "cc:\u00001"],
    ["DEL", "cc:\u007f1"],
  ])("rejects agentId: %s", (_n, agentId) => {
    expect(parseEvent({ ...base(), agentId }, now)).toEqual({ ok: false, error: "invalid" });
  });

  it("rejects an invalid parentId instead of turning the child into a desk agent", () => {
    expect(parseEvent({ ...base(), parentId: "p".repeat(129) }, now)).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(parseEvent({ ...base(), parentId: "cc:\u001b[31m" }, now)).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(parseEvent({ ...base(), parentId: 42 }, now)).toEqual({ ok: false, error: "invalid" });
  });

  it("treats a missing or empty parentId as none", () => {
    const { parentId: _p, ...noParent } = base();
    expect(parseEvent(noParent, now).ok && true).toBe(true);
    const r = parseEvent({ ...base(), parentId: "" }, now);
    expect(r.ok && r.event.parentId).toBe(null);
    const ok = parseEvent({ ...base(), parentId: "p".repeat(128) }, now);
    expect(ok.ok && ok.event.parentId).toBe("p".repeat(128));
  });

  it("accepts an agentId of exactly 128 chars", () => {
    expect(parseEvent({ ...base(), agentId: "a".repeat(128) }, now).ok).toBe(true);
  });
});
