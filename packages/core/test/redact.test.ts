import { describe, expect, it } from "vitest";
import type { Activity, Kind, NgantorEvent } from "../src/event";
import type { AgentState, Change } from "../src/office";
import { applyEvent, emptyOffice } from "../src/office";
import { publicMessages, publicSnapshot, toPublicAgent } from "../src/redact";
import { tick } from "../src/timers";

const MARK = "SECRET_MARKER";

const agent = (over: Partial<AgentState> = {}): AgentState => ({
  id: "a1",
  source: "claude-code",
  parentId: null,
  label: { name: "Claude", project: "rahasia-proyek" },
  ordinal: 2,
  status: "coding",
  spot: "desk",
  desk: 0,
  lastEventAt: 1_000,
  statusSince: Date.UTC(2026, 11, 5, 1, 2, 3),
  detail: { cmd: MARK },
  ...over,
});

const stateWith = (a: AgentState) => ({ ...emptyOffice(), agents: { [a.id]: a } });

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe("redact", () => {
  it("public agent never contains detail", () => {
    const a = agent();
    const s = stateWith(a);
    const changes: Change[] = [
      { type: "upsert", id: "a1" },
      { type: "leave", id: "x" },
    ];
    for (const mode of ["project", "generic"] as const) {
      const out = JSON.stringify([
        toPublicAgent(a, mode),
        publicSnapshot(s, mode),
        publicMessages(s, changes, mode),
      ]);
      expect(out).not.toContain(MARK);
      expect(out).not.toContain('"detail"');
    }
  });

  it("generic labels hide project", () => {
    const p = toPublicAgent(agent(), "generic");
    expect(p.name).toBe("Claude 2");
    expect("project" in p).toBe(false);
  });

  it("generic subagent is named Asisten", () => {
    const p = toPublicAgent(agent({ parentId: "p" }), "generic");
    expect(p.name).toBe("Asisten");
    expect("project" in p).toBe(false);
  });

  it("project labels keep project", () => {
    const p = toPublicAgent(agent(), "project");
    expect(p).toEqual({
      id: "a1",
      parentId: null,
      name: "Claude",
      project: "rahasia-proyek",
      status: "coding",
      spot: "desk",
      desk: 0,
      since: "2026-12-05T01:02:03.000Z",
    });
  });

  it("leave change becomes leave message", () => {
    expect(publicMessages(emptyOffice(), [{ type: "leave", id: "a1" }], "generic")).toEqual([
      { v: 1, type: "leave", id: "a1" },
    ]);
  });

  it("upsert for a missing agent is skipped", () => {
    expect(publicMessages(emptyOffice(), [{ type: "upsert", id: "gone" }], "generic")).toEqual([]);
  });

  it("snapshot lists all agents", () => {
    const m = publicSnapshot(stateWith(agent()), "project");
    expect(m).toMatchObject({ v: 1, type: "snapshot" });
    expect(m.type === "snapshot" && m.agents).toHaveLength(1);
  });

  it("property: no public message leaks detail", () => {
    const rnd = mulberry32(42);
    const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
    const ids = ["a", "b", "c", "d"];
    const kinds: Kind[] = [
      "session.start",
      "session.end",
      "activity",
      "waiting",
      "error",
      "subagent.start",
      "subagent.end",
    ];
    const acts: Activity[] = [
      "coding",
      "research",
      "command",
      "meeting",
      "message",
      "tool",
      "active",
    ];
    let state = emptyOffice();
    let now = 0;
    const msgs: unknown[] = [];
    let held = false;
    for (let i = 0; i < 200; i++) {
      now += Math.floor(rnd() * 400_000);
      const kind = pick(kinds);
      const agentId = pick(ids);
      const e: NgantorEvent = {
        v: 1,
        source: pick(["claude-code", "hermes", "generic"] as const),
        agentId,
        parentId: kind.startsWith("subagent") ? pick(ids.filter((x) => x !== agentId)) : null,
        kind,
        label: { name: "Claude", project: "proj" },
        detail: { note: MARK },
        ts: new Date(now).toISOString(),
        ...(kind === "activity" ? { activity: pick(acts) } : {}),
      };
      const r = applyEvent(state, e, now);
      state = r.state;
      if (Object.values(state.agents).some((a) => JSON.stringify(a.detail ?? {}).includes(MARK))) {
        held = true;
      }
      msgs.push(publicMessages(state, r.changes, pick(["project", "generic"] as const)));
      const t = tick(state, now + 1);
      state = t.state;
      msgs.push(publicMessages(state, t.changes, "generic"), publicSnapshot(state, "project"));
    }
    const out = JSON.stringify(msgs);
    expect(out).not.toContain(MARK);
    expect(out).not.toContain('"detail"');
    expect(held).toBe(true);
  });
});
