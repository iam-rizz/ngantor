import type { ActivityItem, DetailAgent, PublicAgent, ServerMessage } from "@ngantor/core";
import { describe, expect, it } from "vitest";
import { Store } from "../src/store";

const agent = (id: string, name = id): PublicAgent => ({
  id,
  parentId: null,
  name,
  status: "coding",
  spot: "desk",
  desk: 0,
  since: "2026-12-05T00:00:00.000Z",
});

describe("Store", () => {
  it("snapshot replaces all agents", () => {
    const s = new Store();
    s.apply({ v: 1, type: "upsert", agent: agent("old") });
    s.apply({ v: 1, type: "snapshot", mode: "public", agents: [agent("a"), agent("b")] });
    expect([...s.agents.keys()]).toEqual(["a", "b"]);
  });

  it("upsert adds or updates", () => {
    const s = new Store();
    s.apply({ v: 1, type: "upsert", agent: agent("a", "One") });
    s.apply({ v: 1, type: "upsert", agent: agent("a", "Two") });
    expect(s.agents.size).toBe(1);
    expect(s.agents.get("a")?.name).toBe("Two");
  });

  it("leave removes", () => {
    const s = new Store();
    s.apply({ v: 1, type: "snapshot", mode: "public", agents: [agent("a")] });
    s.apply({ v: 1, type: "leave", id: "a" });
    expect(s.agents.size).toBe(0);
  });

  it("ignores unknown message types and bad JSON", () => {
    const s = new Store();
    s.apply({ v: 1, type: "snapshot", mode: "public", agents: [agent("a")] });
    const bad: unknown[] = [
      null,
      "x",
      42,
      [],
      {},
      { v: 2, type: "leave", id: "a" },
      { v: 1, type: "nope" },
      { v: 1, type: "upsert", agent: {} },
      { v: 1, type: "upsert" },
      { v: 1, type: "leave" },
      { v: 1, type: "snapshot", mode: "public", agents: "x" },
    ];
    for (const m of bad) expect(() => s.apply(m as ServerMessage)).not.toThrow();
    expect([...s.agents.keys()]).toEqual(["a"]);
  });

  it("notifies subscribers and supports unsubscribe", () => {
    const s = new Store();
    const events: unknown[] = [];
    const off = s.subscribe((e) => events.push(e));
    s.apply({ v: 1, type: "snapshot", mode: "public", agents: [] });
    s.apply({ v: 1, type: "upsert", agent: agent("a") });
    s.apply({ v: 1, type: "leave", id: "a" });
    off();
    s.apply({ v: 1, type: "leave", id: "a" });
    expect(events).toEqual([
      { type: "snapshot" },
      { type: "upsert", id: "a" },
      { type: "leave", id: "a" },
    ]);
  });

  const dAgent = (id: string): DetailAgent => ({
    ...agent(id),
    source: "claude-code",
    detail: { tool: "Edit" },
  });
  const act = (n: number, over: Partial<ActivityItem> = {}): ActivityItem => ({
    at: `2026-12-05T00:00:${String(n).padStart(2, "0")}.000Z`,
    agentId: "a",
    name: "A",
    kind: "activity",
    activity: "coding",
    detail: { tool: "Edit", target: `f${n}.ts` },
    ...over,
  });
  const detailSnap = (activity: ActivityItem[]): ServerMessage => ({
    v: 1,
    type: "snapshot",
    mode: "detail",
    user: "rizz",
    agents: [dAgent("a")],
    activity,
  });

  it("tracks mode and user from snapshots", () => {
    const s = new Store();
    expect(s.mode).toBe("public");
    expect(s.user).toBeNull();
    s.apply(detailSnap([]));
    expect(s.mode).toBe("detail");
    expect(s.user).toBe("rizz");
    s.apply({ v: 1, type: "snapshot", mode: "public", agents: [agent("a")] });
    expect(s.mode).toBe("public");
    expect(s.user).toBeNull();
  });

  it("public feed records status changes only", () => {
    const s = new Store();
    s.apply({ v: 1, type: "snapshot", mode: "public", agents: [agent("a", "Ana")] });
    expect(s.feed).toEqual([]);
    s.apply({ v: 1, type: "upsert", agent: agent("a", "Ana") });
    expect(s.feed).toEqual([]);
    s.apply({ v: 1, type: "upsert", agent: { ...agent("a", "Ana"), status: "waiting" } });
    expect(s.feed).toHaveLength(1);
    expect(s.feed[0]).toMatchObject({ agentId: "a", name: "Ana", text: "menunggu kamu" });
    s.apply({
      v: 1,
      type: "upsert",
      agent: { ...agent("a", "Ana"), status: "waiting", name: "Ani" },
    });
    expect(s.feed).toHaveLength(1);
  });

  it("detail feed is seeded from snapshot activity and grows with activity messages", () => {
    const s = new Store();
    const events: unknown[] = [];
    s.subscribe((e) => events.push(e));
    s.apply(detailSnap([act(1), act(2)]));
    expect(s.feed.map((f) => f.text)).toEqual(["Edit f2.ts", "Edit f1.ts"]);
    s.apply({ v: 1, type: "activity", item: act(3, { kind: "session.end", detail: undefined }) });
    expect(s.feed.map((f) => f.text)).toEqual(["pulang", "Edit f2.ts", "Edit f1.ts"]);
    expect(events.at(-1)).toEqual({ type: "activity" });
    s.apply({ v: 1, type: "upsert", agent: { ...dAgent("a"), status: "waiting" } });
    expect(s.feed).toHaveLength(3);
    expect(s.agents.get("a")?.status).toBe("waiting");
  });

  it("feed keeps the newest 30", () => {
    const s = new Store();
    s.apply(detailSnap(Array.from({ length: 40 }, (_, i) => act(i))));
    expect(s.feed).toHaveLength(30);
    expect(s.feed[0]?.text).toBe("Edit f39.ts");
    expect(s.feed[29]?.text).toBe("Edit f10.ts");
    s.apply({ v: 1, type: "activity", item: act(41) });
    expect(s.feed).toHaveLength(30);
    expect(s.feed[0]?.text).toBe("Edit f41.ts");
    expect(s.feed[29]?.text).toBe("Edit f11.ts");
  });

  it("switching to a public snapshot drops detail fields and feed", () => {
    const s = new Store();
    s.apply(detailSnap([act(1)]));
    const leaky = { ...agent("a"), source: "claude-code", detail: { tool: "Edit" } };
    s.apply({
      v: 1,
      type: "snapshot",
      mode: "public",
      agents: [leaky],
    } as unknown as ServerMessage);
    expect(s.feed).toEqual([]);
    expect(s.user).toBeNull();
    expect(s.agents.get("a")).toEqual(agent("a"));
  });

  it("drops malformed activity items and detail snapshots without throwing", () => {
    const s = new Store();
    s.apply(detailSnap([act(1)]));
    const bad: unknown[] = [
      { v: 1, type: "activity" },
      { v: 1, type: "activity", item: null },
      { v: 1, type: "activity", item: { at: 1 } },
      { v: 1, type: "activity", item: { ...act(2), kind: "nope" } },
      { v: 1, type: "activity", item: { ...act(2), detail: "x" } },
      { v: 1, type: "snapshot", mode: "detail", agents: [], activity: [] },
      { v: 1, type: "snapshot", mode: "detail", user: "u", agents: [], activity: "x" },
      { v: 1, type: "snapshot", mode: "detail", user: "u", agents: "x", activity: [] },
      { v: 1, type: "snapshot", mode: "weird", agents: [] },
    ];
    for (const m of bad) expect(() => s.apply(m as ServerMessage)).not.toThrow();
    expect(s.feed).toHaveLength(1);
    expect(s.mode).toBe("detail");
    expect(s.user).toBe("rizz");
    s.apply({
      v: 1,
      type: "snapshot",
      mode: "detail",
      user: "u",
      agents: [],
      activity: [act(5), { x: 1 }],
    } as unknown as ServerMessage);
    expect(s.feed).toHaveLength(1);
  });

  it("a public upsert is stored without detail or source fields", () => {
    const s = new Store();
    const leaky = { ...agent("a"), source: "claude-code", detail: { tool: "Edit" } };
    s.apply({ v: 1, type: "upsert", agent: leaky } as unknown as ServerMessage);
    expect(s.agents.get("a")).toEqual(agent("a"));
  });

  it("drops upserts and snapshot agents without string name or since", () => {
    const s = new Store();
    const { name: _n, ...noName } = agent("a");
    const { since: _s, ...noSince } = agent("b");
    s.apply({ v: 1, type: "upsert", agent: noName } as unknown as ServerMessage);
    s.apply({ v: 1, type: "upsert", agent: noSince } as unknown as ServerMessage);
    s.apply({
      v: 1,
      type: "snapshot",
      mode: "public",
      agents: [noName, agent("c")],
    } as unknown as ServerMessage);
    expect([...s.agents.keys()]).toEqual(["c"]);
    expect(s.feed).toEqual([]);
  });

  it("the first public upsert of an unknown agent adds a feed item", () => {
    const s = new Store();
    s.apply({ v: 1, type: "upsert", agent: { ...agent("a", "Ana"), status: "arrived" } });
    expect(s.feed).toHaveLength(1);
    expect(s.feed[0]).toMatchObject({ agentId: "a", name: "Ana", text: "baru datang" });
  });

  it("reset() drops detail mode, user and feed and notifies", () => {
    const s = new Store();
    s.apply(detailSnap([act(1)]));
    const events: unknown[] = [];
    s.subscribe((e) => events.push(e));
    s.reset();
    expect(s.mode).toBe("public");
    expect(s.user).toBeNull();
    expect(s.feed).toEqual([]);
    expect(events).toEqual([{ type: "snapshot" }]);
  });

  it("reset() keeps the roster but strips detail fields from every agent", () => {
    const s = new Store();
    s.apply({
      v: 1,
      type: "snapshot",
      mode: "detail",
      user: "rizz",
      agents: [dAgent("a"), { ...dAgent("b"), parentId: "a", project: "ngantor" }],
      activity: [],
    });
    s.reset();
    expect([...s.agents.keys()]).toEqual(["a", "b"]);
    expect(s.agents.get("a")).toEqual(agent("a"));
    expect(s.agents.get("b")).toEqual({ ...agent("b"), parentId: "a", project: "ngantor" });
    for (const a of s.agents.values()) {
      expect(a).not.toHaveProperty("detail");
      expect(a).not.toHaveProperty("source");
    }
  });

  it("reset() on a public store keeps the same agents", () => {
    const s = new Store();
    s.apply({ v: 1, type: "snapshot", mode: "public", agents: [agent("a"), agent("b")] });
    s.reset();
    expect([...s.agents.values()]).toEqual([agent("a"), agent("b")]);
  });

  it("a snapshot after reset() still removes agents that are gone", () => {
    const s = new Store();
    s.apply(detailSnap([]));
    s.reset();
    s.apply({ v: 1, type: "snapshot", mode: "public", agents: [] });
    expect(s.agents.size).toBe(0);
  });

  it("an event already in the snapshot feed is not duplicated by later upserts", () => {
    const s = new Store();
    s.apply(detailSnap([act(1)]));
    s.apply({ v: 1, type: "upsert", agent: { ...dAgent("a"), status: "coding" } });
    s.apply({ v: 1, type: "upsert", agent: { ...dAgent("a"), status: "waiting" } });
    expect(s.feed.map((f) => f.text)).toEqual(["Edit f1.ts"]);
    s.apply(detailSnap([act(1)]));
    expect(s.feed).toHaveLength(1);
  });

  it("an activity frame followed by a snapshot holding the same item leaves it once", () => {
    const s = new Store();
    s.apply(detailSnap([]));
    s.apply({ v: 1, type: "activity", item: act(1) });
    s.apply(detailSnap([act(1)]));
    expect(s.feed.map((f) => f.text)).toEqual(["Edit f1.ts"]);
  });
});
