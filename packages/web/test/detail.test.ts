import type { ActivityItem, DetailAgent, PublicAgent } from "@ngantor/core";
import { describe, expect, it } from "vitest";
import { describeDetail, feedText, sourceLabel } from "../src/detail";

const item = (over: Partial<ActivityItem>): ActivityItem => ({
  at: "2026-12-05T00:00:00.000Z",
  agentId: "a",
  name: "A",
  kind: "activity",
  ...over,
});

const detailAgent = (over: Partial<DetailAgent>): DetailAgent => ({
  id: "a",
  parentId: null,
  name: "A",
  status: "coding",
  spot: "desk",
  desk: 0,
  since: "2026-12-05T00:00:00.000Z",
  source: "claude-code",
  ...over,
});

describe("describeDetail", () => {
  it("formats tool and target", () => {
    expect(describeDetail({ tool: "Edit", target: "src/a.ts" })).toBe("Edit src/a.ts");
    expect(describeDetail({ tool: "Edit" })).toBe("Edit");
  });

  it("formats a failed command", () => {
    expect(describeDetail({ tool: "Bash", exitCode: 2 })).toBe("Bash gagal (exit 2)");
  });

  it("returns an empty string for nothing", () => {
    expect(describeDetail(undefined)).toBe("");
    expect(describeDetail({})).toBe("");
  });

  it("joins other shapes as k: v", () => {
    expect(describeDetail({ a: "x", b: 1 })).toBe("a: x · b: 1");
  });

  it("describeDetail handles nested and long values", () => {
    expect(describeDetail({ a: { b: [1, 2] } })).toBe('a: {"b":[1,2]}');
    const long = describeDetail({ note: "x".repeat(500) });
    expect(long).toHaveLength(160);
    expect(long.endsWith("…")).toBe(true);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(describeDetail({ c: circular, n: 10n })).toBe(
      "c: [unserializable] · n: [unserializable]",
    );
    expect(describeDetail({ a: { b: { c: 1 } }, d: [{ e: 1 }], f: null })).not.toContain(
      "[object Object]",
    );
  });
});

describe("feedText", () => {
  it("prefers the detail text", () => {
    expect(feedText(item({ detail: { tool: "Edit", target: "a.ts" } }))).toBe("Edit a.ts");
  });

  it("feedText falls back to the event kind", () => {
    expect(feedText(item({ kind: "session.start" }))).toBe("datang");
    expect(feedText(item({ kind: "session.end" }))).toBe("pulang");
    expect(feedText(item({ kind: "subagent.start" }))).toBe("memanggil asisten");
    expect(feedText(item({ kind: "subagent.end" }))).toBe("asisten selesai");
    expect(feedText(item({ kind: "waiting" }))).toBe("menunggu kamu");
    expect(feedText(item({ kind: "error" }))).toBe("ada masalah");
    expect(feedText(item({ kind: "activity", activity: "coding" }))).toBe("sedang coding");
    expect(feedText(item({ kind: "activity" }))).toBe("aktif");
    expect(feedText(item({ kind: "activity", detail: {} }))).toBe("aktif");
  });
});

describe("sourceLabel", () => {
  it("sourceLabel per source", () => {
    const parent = { id: "p", name: "Induk" } as PublicAgent;
    expect(sourceLabel(detailAgent({ parentId: "p" }), parent)).toBe("Subagent dari Induk");
    expect(sourceLabel(detailAgent({ parentId: "p" }))).toBe("Subagent dari agent lain");
    expect(sourceLabel(detailAgent({ source: "claude-code" }))).toBe("Claude Code · hooks");
    expect(sourceLabel(detailAgent({ source: "hermes" }))).toBe("Hermes Agent · webhook");
    expect(sourceLabel(detailAgent({ source: "generic" }))).toBe("Agent lain · HTTP");
  });
});
