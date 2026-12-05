import type { PublicAgent, ServerMessage } from "@ngantor/core";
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
});
