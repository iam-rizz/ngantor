import { describe, expect, it } from "vitest";
import type { NgantorEvent } from "../src/event";
import type { OfficeState } from "../src/office";
import { applyEvent, DESK_COUNT, emptyOffice, MAX_AGENTS, RECENT_LIMIT } from "../src/office";

const ev = (over: Partial<NgantorEvent> & { agentId: string }): NgantorEvent => ({
  v: 1,
  source: "claude-code",
  parentId: null,
  kind: "activity",
  activity: "active",
  label: { name: "Claude" },
  ts: "2026-12-05T00:00:00Z",
  ...over,
});

const run = (events: Array<[NgantorEvent, number]>, state = emptyOffice()) => {
  let s = state;
  for (const [e, t] of events) s = applyEvent(s, e, t).state;
  return s;
};

const start = (id: string) => ev({ agentId: id, kind: "session.start" });

describe("applyEvent", () => {
  it("exposes limits", () => {
    expect([MAX_AGENTS, DESK_COUNT, RECENT_LIMIT]).toEqual([8, 8, 50]);
  });

  it("session.start creates agent at lowest free desk with status arrived", () => {
    const { state, changes } = applyEvent(emptyOffice(), start("a"), 1000);
    expect(state.agents.a).toMatchObject({
      status: "arrived",
      spot: "desk",
      desk: 0,
      ordinal: 1,
      parentId: null,
      lastEventAt: 1000,
      statusSince: 1000,
    });
    expect(changes).toEqual([{ type: "upsert", id: "a" }]);
    const s2 = applyEvent(state, start("b"), 2000).state;
    expect(s2.agents.b?.desk).toBe(1);
  });

  it("activity coding moves agent to desk; research to shelf", () => {
    let s = run([[start("a"), 1]]);
    s = applyEvent(s, ev({ agentId: "a", activity: "coding" }), 2).state;
    expect(s.agents.a).toMatchObject({ status: "coding", spot: "desk", statusSince: 2 });
    s = applyEvent(s, ev({ agentId: "a", activity: "research" }), 3).state;
    expect(s.agents.a).toMatchObject({ status: "research", spot: "shelf", desk: 0 });
  });

  it("last event wins", () => {
    const s = run([
      [start("a"), 1],
      [ev({ agentId: "a", activity: "coding" }), 2],
      [ev({ agentId: "a", kind: "waiting", activity: undefined }), 3],
    ]);
    expect(s.agents.a?.status).toBe("waiting");
  });

  it("creates agent on first non-start event", () => {
    const s = run([[ev({ agentId: "x", activity: "command" }), 5]]);
    expect(s.agents.x).toMatchObject({ status: "command", spot: "desk", desk: 0 });
  });

  it("session.end removes agent and frees desk", () => {
    let s = run([
      [start("a"), 1],
      [start("b"), 2],
    ]);
    const r = applyEvent(s, ev({ agentId: "a", kind: "session.end" }), 3);
    expect(r.state.agents.a).toBeUndefined();
    expect(r.changes).toEqual([{ type: "leave", id: "a" }]);
    s = applyEvent(r.state, start("c"), 4).state;
    expect(s.agents.c?.desk).toBe(0);
  });

  it("subagent.start puts parent in meeting and creates assistant", () => {
    let s = run([[start("p"), 1]]);
    const r = applyEvent(
      s,
      ev({
        agentId: "c1",
        parentId: "p",
        kind: "subagent.start",
        label: { name: "Asisten · Explore" },
      }),
      2,
    );
    s = r.state;
    expect(s.agents.p).toMatchObject({ status: "meeting", spot: "meeting", desk: 0 });
    expect(s.agents.c1).toMatchObject({
      parentId: "p",
      label: { name: "Asisten · Explore" },
      spot: "meeting",
      desk: null,
    });
    expect(r.changes).toEqual(
      expect.arrayContaining([
        { type: "upsert", id: "p" },
        { type: "upsert", id: "c1" },
      ]),
    );
  });

  const twoKids = () =>
    run([
      [start("p"), 1],
      [
        ev({
          agentId: "c1",
          parentId: "p",
          kind: "subagent.start",
          label: { name: "Asisten · A" },
        }),
        2,
      ],
      [
        ev({
          agentId: "c2",
          parentId: "p",
          kind: "subagent.start",
          label: { name: "Asisten · B" },
        }),
        3,
      ],
    ]);

  it("parent stays in meeting until last subagent ends", () => {
    let s = twoKids();
    const r1 = applyEvent(s, ev({ agentId: "c1", parentId: "p", kind: "subagent.end" }), 4);
    s = r1.state;
    expect(s.agents.c1).toBeUndefined();
    expect(s.agents.p?.status).toBe("meeting");
    expect(r1.changes).toContainEqual({ type: "leave", id: "c1" });
    s = applyEvent(s, ev({ agentId: "c2", parentId: "p", kind: "subagent.end" }), 5).state;
    expect(s.agents.p).toMatchObject({ status: "active", spot: "desk", desk: 0, statusSince: 5 });
  });

  it("subagent.end for unknown child is ignored", () => {
    const s = run([[start("p"), 1]]);
    const r = applyEvent(s, ev({ agentId: "ghost", parentId: "p", kind: "subagent.end" }), 2);
    expect(r.changes).toEqual([]);
    expect(r.state).toEqual(s);
  });

  it("session.end of parent also removes its subagents", () => {
    const r = applyEvent(twoKids(), ev({ agentId: "p", kind: "session.end" }), 9);
    expect(Object.keys(r.state.agents)).toEqual([]);
    expect(r.changes).toEqual(
      expect.arrayContaining([
        { type: "leave", id: "p" },
        { type: "leave", id: "c1" },
        { type: "leave", id: "c2" },
      ]),
    );
    expect(r.changes).toHaveLength(3);
  });

  const fill = (n: number, status: "active" | "waiting" | "error" = "active") => {
    let s: OfficeState = emptyOffice();
    for (let i = 0; i < n; i++) {
      s = applyEvent(s, start(`a${i}`), 100 + i).state;
      if (status === "waiting") {
        s = applyEvent(
          s,
          ev({ agentId: `a${i}`, kind: "waiting", activity: undefined }),
          100 + i,
        ).state;
      } else if (status === "error") {
        s = applyEvent(
          s,
          ev({ agentId: `a${i}`, kind: "error", activity: undefined }),
          100 + i,
        ).state;
      }
    }
    return s;
  };

  it("ninth agent evicts longest idle", () => {
    let s = fill(8);
    // idle is a status set by tick (Task 4); simulate directly
    s = {
      ...s,
      agents: {
        ...s.agents,
        a3: { ...s.agents.a3, status: "idle", spot: "sofa", lastEventAt: 50 },
        a5: { ...s.agents.a5, status: "idle", spot: "sofa", lastEventAt: 10 },
      },
    };
    const r = applyEvent(s, start("n"), 1000);
    expect(r.state.agents.a5).toBeUndefined();
    expect(r.state.agents.a3).toBeDefined();
    expect(r.state.agents.n).toMatchObject({ desk: s.agents.a5?.desk });
    expect(r.changes).toEqual([
      { type: "leave", id: "a5" },
      { type: "upsert", id: "n" },
    ]);
  });

  it("evicts oldest non-protected when none idle", () => {
    const s = fill(8);
    const r = applyEvent(s, start("n"), 1000);
    expect(r.state.agents.a0).toBeUndefined();
    expect(r.state.agents.n).toBeDefined();
  });

  it("waiting and error are never evicted", () => {
    let s = fill(8);
    s = applyEvent(s, ev({ agentId: "a0", kind: "waiting", activity: undefined }), 200).state;
    s = applyEvent(s, ev({ agentId: "a1", kind: "error", activity: undefined }), 201).state;
    const r = applyEvent(s, start("n"), 1000);
    expect(r.state.agents.a0).toBeDefined();
    expect(r.state.agents.a1).toBeDefined();
    expect(r.state.agents.a2).toBeUndefined();
  });

  it("agents with children are not evicted", () => {
    let s = fill(8);
    s = applyEvent(
      s,
      ev({ agentId: "k", parentId: "a0", kind: "subagent.start", label: { name: "Asisten · X" } }),
      150,
    ).state;
    const r = applyEvent(s, start("n"), 1000);
    expect(r.state.agents.a0).toBeDefined();
    expect(r.state.agents.a1).toBeUndefined();
  });

  it("drops new agent when all 8 are protected", () => {
    const s = fill(8, "waiting");
    const r = applyEvent(s, start("n"), 1000);
    expect(r.state.agents.n).toBeUndefined();
    expect(r.changes).toEqual([]);
    expect(r.state).toEqual(s);
    const after = applyEvent(s, ev({ agentId: "a0", kind: "session.end" }), 1001).state;
    expect(
      applyEvent(after, ev({ agentId: "n", activity: "coding" }), 1002).state.agents.n,
    ).toBeDefined();
  });

  it("recent keeps last 50 events", () => {
    let s = emptyOffice();
    for (let i = 0; i < 60; i++) {
      s = applyEvent(
        s,
        ev({
          agentId: "a",
          activity: "coding",
          ts: `2026-12-05T00:00:${String(i).padStart(2, "0")}Z`,
          detail: { i },
        }),
        i,
      ).state;
    }
    expect(s.recent).toHaveLength(50);
    expect(s.recent[0]?.detail).toEqual({ i: 10 });
    expect(s.recent[49]?.detail).toEqual({ i: 59 });
  });

  it("ordinals are not reused", () => {
    let s = run([[start("a"), 1]]);
    s = applyEvent(s, ev({ agentId: "a", kind: "session.end" }), 2).state;
    s = applyEvent(s, start("b"), 3).state;
    expect(s.agents.b?.ordinal).toBe(2);
    s = applyEvent(s, { ...start("c"), label: { name: "Hermes" } }, 4).state;
    expect(s.agents.c?.ordinal).toBe(1);
  });

  it("applyEvent does not mutate input state", () => {
    const s = twoKids();
    const snap = structuredClone(s);
    applyEvent(s, ev({ agentId: "c1", parentId: "p", kind: "subagent.end" }), 10);
    applyEvent(s, ev({ agentId: "p", kind: "session.end" }), 11);
    applyEvent(s, ev({ agentId: "p", activity: "coding" }), 12);
    applyEvent(s, start("z"), 13);
    expect(s).toEqual(snap);
  });
});
