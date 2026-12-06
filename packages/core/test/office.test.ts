import { describe, expect, it } from "vitest";
import type { NgantorEvent } from "../src/event";
import type { OfficeState } from "../src/office";
import {
  applyEvent,
  DESK_COUNT,
  emptyOffice,
  MAX_AGENTS,
  RECENT_LIMIT,
  RECENT_MAX_BYTES,
  removeAgentTree,
} from "../src/office";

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
    let s = fill(7);
    s = applyEvent(
      s,
      ev({ agentId: "k", parentId: "a0", kind: "subagent.start", label: { name: "Asisten · X" } }),
      150,
    ).state;
    expect(Object.keys(s.agents)).toHaveLength(8);
    const r = applyEvent(s, start("n"), 1000);
    expect(r.state.agents.a0).toBeDefined();
    expect(r.state.agents.k).toBeDefined();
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

  it("ordinals are not reused while an agent with that name remains", () => {
    let s = run([
      [start("a"), 1],
      [start("b"), 2],
    ]);
    s = applyEvent(s, ev({ agentId: "a", kind: "session.end" }), 3).state;
    s = applyEvent(s, start("c"), 4).state;
    expect(s.agents.c?.ordinal).toBe(3);
    s = applyEvent(s, { ...start("d"), label: { name: "Hermes" } }, 5).state;
    expect(s.agents.d?.ordinal).toBe(1);
  });

  it("ordinal numbering restarts when the last agent with that name is evicted", () => {
    let s = run([[start("a"), 1]]);
    for (let i = 0; i < 7; i++) {
      s = applyEvent(s, { ...start(`h${i}`), label: { name: "Hermes" } }, 10 + i).state;
    }
    const r = applyEvent(s, start("b"), 100);
    expect(r.state.agents.a).toBeUndefined();
    expect(r.state.agents.b?.ordinal).toBe(1);
  });

  it("ordinal numbering restarts when the last agent with that name leaves", () => {
    let s = run([[start("a"), 1]]);
    s = applyEvent(s, ev({ agentId: "a", kind: "session.end" }), 2).state;
    expect(s.ordinals).toEqual({});
    s = applyEvent(s, start("b"), 3).state;
    expect(s.agents.b?.ordinal).toBe(1);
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

  it("creates unknown parent on subagent.start", () => {
    const r = applyEvent(
      emptyOffice(),
      ev({
        agentId: "c",
        parentId: "p",
        kind: "subagent.start",
        label: { name: "Asisten · Explore", project: "proj" },
      }),
      5,
    );
    expect(r.state.agents.p).toMatchObject({
      label: { name: "Claude", project: "proj" },
      status: "meeting",
      desk: 0,
      parentId: null,
    });
    expect(r.state.agents.c).toMatchObject({ parentId: "p", desk: null, spot: "meeting" });
    expect(r.changes).toEqual(
      expect.arrayContaining([
        { type: "upsert", id: "p" },
        { type: "upsert", id: "c" },
      ]),
    );
  });

  it("subagent.start dropped when full and all protected", () => {
    const s = fill(8, "waiting");
    const r = applyEvent(
      s,
      ev({ agentId: "k", parentId: "a0", kind: "subagent.start", label: { name: "Asisten · X" } }),
      1000,
    );
    expect(r.changes).toEqual([]);
    expect(r.state).toEqual(s);
    expect(r.state.agents.a0?.status).toBe("waiting");
  });

  it("subagent.start with unknown parent needs two slots", () => {
    const s = fill(7, "waiting");
    const r = applyEvent(
      s,
      ev({
        agentId: "k",
        parentId: "ghost",
        kind: "subagent.start",
        label: { name: "Asisten · X" },
      }),
      1000,
    );
    expect(r.changes).toEqual([]);
    expect(r.state).toEqual(s);
  });

  it("subagent counts toward the 8-character cap", () => {
    let s = fill(7);
    s = applyEvent(
      s,
      ev({ agentId: "k", parentId: "a0", kind: "subagent.start", label: { name: "Asisten · X" } }),
      500,
    ).state;
    expect(Object.keys(s.agents)).toHaveLength(8);
    const r = applyEvent(s, start("n"), 1000);
    expect(Object.keys(r.state.agents)).toHaveLength(8);
    expect(r.state.agents.n).toBeDefined();
    expect(r.state.agents.a1).toBeUndefined();
    // the child itself is not waiting/error, so it is the only evictable seat
    const w = fill(7, "waiting");
    const full = applyEvent(
      w,
      ev({ agentId: "k", parentId: "a0", kind: "subagent.start", label: { name: "Asisten · X" } }),
      500,
    ).state;
    expect(full.agents.k).toBeDefined();
    const swapped = applyEvent(full, start("n"), 1000);
    expect(swapped.state.agents.k).toBeUndefined();
    expect(swapped.state.agents.n).toBeDefined();
  });

  it("subagent.start and end keep the parent's own detail", () => {
    let s = run([[ev({ agentId: "p", kind: "session.start", detail: { who: "parent" } }), 1]]);
    s = applyEvent(
      s,
      ev({
        agentId: "c",
        parentId: "p",
        kind: "subagent.start",
        label: { name: "Asisten · A" },
        detail: { who: "child" },
      }),
      2,
    ).state;
    expect(s.agents.p?.detail).toEqual({ who: "parent" });
    expect(s.agents.c?.detail).toEqual({ who: "child" });
    s = applyEvent(
      s,
      ev({ agentId: "c", parentId: "p", kind: "subagent.end", detail: { who: "child-end" } }),
      3,
    ).state;
    expect(s.agents.p?.detail).toEqual({ who: "parent" });
    expect(s.agents.p?.status).toBe("active");
  });

  it("session.end for a subagent id behaves like subagent.end", () => {
    let s = twoKids();
    s = applyEvent(s, ev({ agentId: "c1", kind: "session.end" }), 4).state;
    expect(s.agents.c1).toBeUndefined();
    expect(s.agents.p?.status).toBe("meeting");
    const r = applyEvent(s, ev({ agentId: "c2", kind: "session.end" }), 5);
    expect(r.changes).toEqual([
      { type: "leave", id: "c2" },
      { type: "upsert", id: "p" },
    ]);
    expect(r.state.agents.p).toMatchObject({ status: "active", spot: "desk", desk: 0 });
  });
});

describe("orphan and evicted children", () => {
  const child = (over: Partial<NgantorEvent> = {}) =>
    ev({ agentId: "c", parentId: "p", label: { name: "Asisten · X" }, ...over });

  it("child event before subagent.start creates assistant under parent", () => {
    const s = run([[start("p"), 1]]);
    const r = applyEvent(s, child({ activity: "coding" }), 2);
    expect(r.state.agents.c).toMatchObject({
      parentId: "p",
      desk: null,
      spot: "meeting",
    });
    expect(r.state.agents.p).toMatchObject({ status: "meeting", spot: "meeting" });
    expect(r.changes).toEqual([
      { type: "upsert", id: "p" },
      { type: "upsert", id: "c" },
    ]);
  });

  it("child event with unknown parent creates the parent too", () => {
    const r = applyEvent(emptyOffice(), child(), 1);
    expect(r.state.agents.p).toMatchObject({ parentId: null, status: "meeting" });
    expect(r.state.agents.c?.parentId).toBe("p");
  });

  it("evicted child active again returns as assistant", () => {
    let s = run([
      [start("p"), 1],
      [child({ kind: "subagent.start" }), 2],
    ]);
    s = applyEvent(s, ev({ agentId: "c", parentId: "p", kind: "session.end" }), 3).state;
    expect(s.agents.c).toBeUndefined();
    s = applyEvent(s, child({ activity: "tool" }), 4).state;
    expect(s.agents.c).toMatchObject({ parentId: "p", desk: null, spot: "meeting" });
    expect(s.agents.p?.status).toBe("meeting");
  });

  it("subagent.end removes orphan child", () => {
    let s = run([[start("p"), 1]]);
    s = applyEvent(s, child({ activity: "coding" }), 2).state;
    const r = applyEvent(s, child({ kind: "subagent.end" }), 3);
    expect(r.state.agents.c).toBeUndefined();
    expect(r.state.agents.p).toMatchObject({ status: "active", spot: "desk" });
  });

  it("subagent.end and session.end remove a child stored without parentId", () => {
    for (const kind of ["subagent.end", "session.end"] as const) {
      const s = run([
        [start("p"), 1],
        [ev({ agentId: "c", label: { name: "Asisten · X" } }), 2],
      ]);
      const r = applyEvent(s, child({ kind }), 3);
      expect(r.state.agents.c).toBeUndefined();
      expect(r.state.agents.p).toBeDefined();
    }
  });

  it("child evicted under a waiting parent keeps parent waiting", () => {
    let s = run([
      [start("p"), 1],
      [child({ kind: "subagent.start" }), 2],
      [ev({ agentId: "p", kind: "waiting" }), 3],
    ]);
    for (let i = 0; i < 6; i++) s = applyEvent(s, start(`f${i}`), 4 + i).state;
    expect(Object.keys(s.agents)).toHaveLength(8);
    // The child is the only agent that is neither protected nor a parent, so it is evicted.
    const r = applyEvent(s, start("n"), 100);
    expect(r.state.agents.c).toBeUndefined();
    expect(r.state.agents.p).toMatchObject({ status: "waiting", spot: "desk" });
    expect(r.state.agents.n).toBeDefined();
  });
});

describe("removeAgentTree", () => {
  it("removes parent and children, returns ids, frees desks, does not mutate", () => {
    const s = run([
      [start("p"), 1],
      [start("q"), 2],
      [
        ev({
          agentId: "c1",
          parentId: "p",
          kind: "subagent.start",
          label: { name: "Asisten · A" },
        }),
        3,
      ],
    ]);
    const snap = structuredClone(s.agents);
    const r = removeAgentTree(s.agents, "p");
    expect(s.agents).toEqual(snap);
    expect(r.removed.sort()).toEqual(["c1", "p"]);
    expect(Object.keys(r.agents)).toEqual(["q"]);
    expect(Object.values(r.agents).some((a) => a.desk === 0)).toBe(false);
    expect(removeAgentTree(s.agents, "nope")).toEqual({ agents: s.agents, removed: [] });
  });

  it("renaming an agent gives it a fresh ordinal for the new name", () => {
    let s = run([
      [ev({ agentId: "a", kind: "session.start", label: { name: "Hermes" } }), 1],
      [start("b"), 2],
    ]);
    s = applyEvent(s, ev({ agentId: "b", label: { name: "Hermes" } }), 3).state;
    expect(s.agents.b?.ordinal).toBe(2);
    expect(s.agents.a?.ordinal).toBe(1);
  });

  it("changing only project keeps the ordinal", () => {
    let s = run([
      [start("a"), 1],
      [start("b"), 2],
    ]);
    s = applyEvent(s, ev({ agentId: "b", label: { name: "Claude", project: "x" } }), 3).state;
    expect(s.agents.b?.ordinal).toBe(2);
  });

  it("recent is capped to RECENT_MAX_BYTES, dropping oldest", () => {
    let s = emptyOffice();
    for (let i = 0; i < 50; i++) {
      s = applyEvent(
        s,
        ev({ agentId: "a", ts: `t${i}`, detail: { x: "y".repeat(1900) } }),
        i,
      ).state;
    }
    expect(JSON.stringify(s.recent).length).toBeLessThanOrEqual(RECENT_MAX_BYTES);
    expect(s.recent.length).toBeLessThan(50);
    expect(s.recent.at(-1)?.ts).toBe("t49");
  });

  it("a single maximal event always fits in recent", () => {
    const big = ev({
      agentId: "a".repeat(128),
      label: { name: "n".repeat(64), project: "p".repeat(64) },
      detail: { x: "y".repeat(1900) },
    });
    const s = applyEvent(emptyOffice(), big, 1).state;
    expect(s.recent).toHaveLength(1);
    expect(JSON.stringify(s.recent).length).toBeLessThanOrEqual(RECENT_MAX_BYTES);
  });

  it("renaming a child through subagent.start gives it a fresh ordinal", () => {
    let s = run([
      [ev({ agentId: "p", kind: "session.start", label: { name: "Hermes" } }), 1],
      [ev({ agentId: "c", parentId: "p", kind: "subagent.start", label: { name: "Claude" } }), 2],
    ]);
    s = applyEvent(
      s,
      ev({ agentId: "c", parentId: "p", kind: "subagent.start", label: { name: "Hermes" } }),
      3,
    ).state;
    expect(s.agents.c?.ordinal).toBe(2);
    expect(s.agents.p?.ordinal).toBe(1);
  });

  it("recent is measured in UTF-8 bytes, not UTF-16 chars", () => {
    let s = emptyOffice();
    for (let i = 0; i < 50; i++) {
      s = applyEvent(
        s,
        ev({ agentId: "a", ts: `t${i}`, detail: { x: "漢".repeat(600) } }),
        i,
      ).state;
    }
    expect(new TextEncoder().encode(JSON.stringify(s.recent)).length).toBeLessThanOrEqual(
      RECENT_MAX_BYTES,
    );
    expect(s.recent.at(-1)?.ts).toBe("t49");
  });
});
