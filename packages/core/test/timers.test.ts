import { describe, expect, it } from "vitest";
import type { NgantorEvent } from "../src/event";
import type { OfficeState } from "../src/office";
import { applyEvent, emptyOffice } from "../src/office";
import {
  IDLE_AFTER_MS,
  LEAVE_AFTER_MS,
  nextDeadline,
  tick,
  WAITING_LEAVE_AFTER_MS,
} from "../src/timers";

const ev = (over: Partial<NgantorEvent> & { agentId: string }): NgantorEvent => ({
  v: 1,
  source: "claude-code",
  parentId: null,
  kind: "activity",
  activity: "coding",
  label: { name: "Claude" },
  ts: "2026-12-05T00:00:00Z",
  ...over,
});

const run = (events: Array<[NgantorEvent, number]>): OfficeState => {
  let s = emptyOffice();
  for (const [e, t] of events) s = applyEvent(s, e, t).state;
  return s;
};

const withLastEvent = (s: OfficeState, id: string, at: number): OfficeState => {
  const agent = s.agents[id];
  if (!agent) throw new Error(`missing ${id}`);
  return { ...s, agents: { ...s.agents, [id]: { ...agent, lastEventAt: at } } };
};

const withChild = () =>
  run([
    [ev({ agentId: "p" }), 0],
    [ev({ agentId: "c", parentId: "p", kind: "subagent.start" }), 0],
  ]);

describe("timers", () => {
  it("exposes constants", () => {
    expect([IDLE_AFTER_MS, LEAVE_AFTER_MS, WAITING_LEAVE_AFTER_MS]).toEqual([
      300_000, 1_800_000, 86_400_000,
    ]);
  });

  it("becomes idle after 5 minutes", () => {
    const s = run([[ev({ agentId: "a" }), 0]]);
    const early = tick(s, 299_999);
    expect(early.changes).toEqual([]);
    expect(early.state.agents.a?.status).toBe("coding");
    const r = tick(s, 300_000);
    expect(r.state.agents.a).toMatchObject({
      status: "idle",
      spot: "sofa",
      lastEventAt: 0,
      statusSince: 300_000,
    });
    expect(r.changes).toEqual([{ type: "upsert", id: "a" }]);
  });

  it("waiting does not go idle, is still present at 31 minutes and leaves after 24 hours", () => {
    const s = run([[ev({ agentId: "a", kind: "waiting" }), 0]]);
    const at31 = tick(s, 31 * 60_000);
    expect(at31.changes).toEqual([]);
    expect(at31.state.agents.a?.status).toBe("waiting");
    expect(nextDeadline(s)).toBe(WAITING_LEAVE_AFTER_MS);
    expect(tick(s, WAITING_LEAVE_AFTER_MS - 1).changes).toEqual([]);
    expect(tick(s, WAITING_LEAVE_AFTER_MS).changes).toEqual([{ type: "leave", id: "a" }]);
  });

  it("error does not go idle and is gone after 31 minutes", () => {
    const s = run([[ev({ agentId: "a", kind: "error" }), 0]]);
    expect(tick(s, IDLE_AFTER_MS + 1).changes).toEqual([]);
    const at31 = tick(s, 31 * 60_000);
    expect(at31.changes).toEqual([{ type: "leave", id: "a" }]);
    expect(at31.state.agents.a).toBeUndefined();
  });

  it("a waiting subagent keeps its family for 24 hours", () => {
    let s = withChild();
    s = applyEvent(s, ev({ agentId: "c", parentId: "p", kind: "waiting" }), 0).state;
    expect(tick(s, 31 * 60_000).state.agents.c?.status).toBe("waiting");
    expect(tick(s, WAITING_LEAVE_AFTER_MS).state.agents).toEqual({});
  });

  it("leaves after 30 minutes and frees desk", () => {
    let s = run([[ev({ agentId: "a" }), 0]]);
    s = tick(s, IDLE_AFTER_MS).state;
    const r = tick(s, LEAVE_AFTER_MS);
    expect(r.changes).toEqual([{ type: "leave", id: "a" }]);
    expect(r.state.agents.a).toBeUndefined();
    const next = applyEvent(r.state, ev({ agentId: "b" }), LEAVE_AFTER_MS + 1).state;
    expect(next.agents.b?.desk).toBe(0);
  });

  it("new event after idle restores status", () => {
    let s = run([[ev({ agentId: "a" }), 0]]);
    s = tick(s, IDLE_AFTER_MS).state;
    s = applyEvent(s, ev({ agentId: "a", activity: "research" }), IDLE_AFTER_MS + 5).state;
    expect(s.agents.a).toMatchObject({ status: "research", spot: "shelf" });
    expect(tick(s, IDLE_AFTER_MS + 6).changes).toEqual([]);
  });

  it("parent leaving removes its children", () => {
    const r = tick(withChild(), LEAVE_AFTER_MS);
    expect(r.changes).toEqual([
      { type: "leave", id: "p" },
      { type: "leave", id: "c" },
    ]);
    expect(r.state.agents).toEqual({});
  });

  it("idle child does not move parent out of meeting", () => {
    const s = withLastEvent(withChild(), "p", 200_000);
    const r = tick(s, IDLE_AFTER_MS);
    expect(r.state.agents.c).toMatchObject({ status: "idle", spot: "meeting" });
    expect(r.state.agents.p?.status).toBe("meeting");
    expect(r.changes).toEqual([{ type: "upsert", id: "c" }]);
  });

  it("child leaving returns meeting parent to active at desk", () => {
    const s = withLastEvent(withChild(), "p", LEAVE_AFTER_MS - 1000);
    const r = tick(s, LEAVE_AFTER_MS);
    expect(r.changes).toEqual([
      { type: "leave", id: "c" },
      { type: "upsert", id: "p" },
    ]);
    expect(r.state.agents.p).toMatchObject({
      status: "active",
      spot: "desk",
      lastEventAt: LEAVE_AFTER_MS - 1000,
    });
  });

  it("parent with active subagents does not go idle", () => {
    const s = withChild();
    const r = tick(s, IDLE_AFTER_MS);
    expect(r.state.agents.p?.status).toBe("meeting");
    expect(r.state.agents.c?.status).toBe("idle");
    expect(tick(r.state, IDLE_AFTER_MS + 1).changes).toEqual([]);
    expect(nextDeadline(r.state)).toBe(LEAVE_AFTER_MS);
    expect(nextDeadline(s)).toBe(IDLE_AFTER_MS);
  });

  it("busy subagent keeps parent from leaving", () => {
    const busy = 29 * 60_000;
    const s = withLastEvent(withChild(), "c", busy);
    const at31 = tick(s, 31 * 60_000);
    expect(at31.changes).toEqual([]);
    expect(at31.state.agents.p).toBeDefined();
    expect(nextDeadline(at31.state)).toBe(busy + IDLE_AFTER_MS);
    const idled = tick(at31.state, busy + IDLE_AFTER_MS).state;
    expect(nextDeadline(idled)).toBe(busy + LEAVE_AFTER_MS);
    const at60 = tick(s, 60 * 60_000);
    expect(at60.state.agents).toEqual({});
  });

  it("nextDeadline returns earliest idle or leave time", () => {
    const s = run([
      [ev({ agentId: "a" }), 1000],
      [ev({ agentId: "b", kind: "waiting" }), 500],
    ]);
    expect(nextDeadline(s)).toBe(1000 + IDLE_AFTER_MS);
    const idled = tick(s, 1000 + IDLE_AFTER_MS).state;
    expect(nextDeadline(idled)).toBe(1000 + LEAVE_AFTER_MS);
    const aLeft = tick(idled, 1000 + LEAVE_AFTER_MS).state;
    expect(Object.keys(aLeft.agents)).toEqual(["b"]);
    expect(nextDeadline(aLeft)).toBe(500 + WAITING_LEAVE_AFTER_MS);
  });

  it("nextDeadline is null for empty office", () => {
    expect(nextDeadline(emptyOffice())).toBeNull();
  });

  it("tick is idempotent", () => {
    const s = run([
      [ev({ agentId: "a" }), 0],
      [ev({ agentId: "b" }), 0],
    ]);
    for (const now of [IDLE_AFTER_MS, LEAVE_AFTER_MS]) {
      const first = tick(s, now);
      const second = tick(first.state, now);
      expect(second.changes).toEqual([]);
      expect(second.state).toBe(first.state);
    }
  });

  it("ordinal numbering restarts when the last agent with that name leaves on a timer", () => {
    const s = run([[ev({ agentId: "a", kind: "session.start", activity: undefined }), 0]]);
    const left = tick(s, LEAVE_AFTER_MS).state;
    expect(left.agents.a).toBeUndefined();
    expect(left.ordinals).toEqual({});
    const next = applyEvent(left, ev({ agentId: "b", kind: "session.start" }), LEAVE_AFTER_MS + 1);
    expect(next.state.agents.b?.ordinal).toBe(1);
  });
});
