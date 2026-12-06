import { describe, expect, it } from "vitest";
import type { Activity, Kind, NgantorEvent } from "../src/event";
import { mapHermes } from "../src/hermes";
import type { AgentState, Change } from "../src/office";
import { applyEvent, emptyOffice } from "../src/office";
import {
  detailMessages,
  detailSnapshot,
  publicMessages,
  publicSnapshot,
  toActivityItem,
  toDetailAgent,
  toPublicAgent,
} from "../src/redact";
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

  it("public snapshot is tagged mode public", () => {
    expect(publicSnapshot(stateWith(agent()), "generic")).toMatchObject({ mode: "public" });
  });

  it("detail agent carries real label, source and detail even in generic mode", () => {
    const d = toDetailAgent(agent());
    expect(d).toEqual({
      id: "a1",
      parentId: null,
      name: "Claude",
      project: "rahasia-proyek",
      status: "coding",
      spot: "desk",
      desk: 0,
      since: "2026-12-05T01:02:03.000Z",
      source: "claude-code",
      detail: { cmd: MARK },
    });
    expect("detail" in toDetailAgent(agent({ detail: undefined }))).toBe(false);
  });

  it("activity item copies label and detail of the event", () => {
    const ev: NgantorEvent = {
      v: 1,
      source: "hermes",
      agentId: "a1",
      parentId: null,
      kind: "activity",
      activity: "coding",
      label: { name: "Claude", project: "p" },
      detail: { x: 1 },
      ts: "2026-12-05T01:02:03.000Z",
    };
    expect(toActivityItem(ev)).toEqual({
      at: "2026-12-05T01:02:03.000Z",
      agentId: "a1",
      name: "Claude",
      project: "p",
      kind: "activity",
      activity: "coding",
      detail: { x: 1 },
    });
    const bare = toActivityItem({
      ...ev,
      detail: undefined,
      activity: undefined,
      label: { name: "C" },
    });
    expect(Object.keys(bare).sort()).toEqual(["agentId", "at", "kind", "name"]);
  });

  it("detail snapshot lists recent events oldest first and names the user", () => {
    const mk = (ts: string): NgantorEvent => ({
      v: 1,
      source: "generic",
      agentId: "a1",
      parentId: null,
      kind: "waiting",
      label: { name: "Claude" },
      ts,
    });
    const s = {
      ...stateWith(agent()),
      recent: [mk("2026-12-05T01:00:00.000Z"), mk("2026-12-05T02:00:00.000Z")],
    };
    const m = detailSnapshot(s, "rizz");
    expect(m).toMatchObject({ v: 1, type: "snapshot", mode: "detail", user: "rizz" });
    expect(m.type === "snapshot" && m.activity.map((i) => i.at)).toEqual([
      "2026-12-05T01:00:00.000Z",
      "2026-12-05T02:00:00.000Z",
    ]);
    expect(
      detailMessages(s, [
        { type: "upsert", id: "a1" },
        { type: "leave", id: "z" },
        { type: "upsert", id: "gone" },
      ]),
    ).toEqual([
      { v: 1, type: "upsert", agent: toDetailAgent(agent()) },
      { v: 1, type: "leave", id: "z" },
    ]);
  });

  it("public messages exclude detail, activity, user for a rich state", () => {
    const ev: NgantorEvent = {
      v: 1,
      source: "generic",
      agentId: "a1",
      parentId: null,
      kind: "activity",
      activity: "coding",
      label: { name: "Claude" },
      detail: { n: MARK },
      ts: "2026-12-05T01:00:00.000Z",
    };
    const s = { ...stateWith(agent()), recent: Array(50).fill(ev) as NgantorEvent[] };
    for (const mode of ["project", "generic"] as const) {
      const out = JSON.stringify([
        publicSnapshot(s, mode),
        publicMessages(s, [{ type: "upsert", id: "a1" }], mode),
      ]);
      for (const bad of [MARK, '"detail"', '"activity"', '"user"']) {
        expect(out).not.toContain(bad);
      }
    }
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

describe("hermes profile in generic mode", () => {
  const hermesEvent = async (profile: string) => {
    const r = await mapHermes({
      hook_event_name: "pre_tool_call",
      profile,
      tool_name: "terminal",
      cwd: "/home/u/acme-proj",
      extra: {},
      timestamp: "2026-12-06T10:00:00Z",
    });
    if (r.kind !== "event") throw new Error("expected event");
    return r.event;
  };

  it("publishes no profile string anywhere, including the id", async () => {
    let state = emptyOffice();
    for (const profile of ["acme-client", "default"]) {
      state = applyEvent(state, await hermesEvent(profile), 1_000).state;
    }
    const snap = publicSnapshot(state, "generic");
    if (snap.type !== "snapshot") throw new Error("expected snapshot");
    const text = JSON.stringify(snap);
    expect(text).not.toContain("acme-client");
    expect(text).not.toContain("acme");
    expect(snap.agents.map((a) => a.name).sort()).toEqual(["Hermes 1", "Hermes 2"]);
    // The detail view still shows the profile.
    expect(JSON.stringify(detailSnapshot(state, "admin"))).toContain("Hermes · acme-client");
  });

  it("keeps generic upserts free of the profile", async () => {
    const r = applyEvent(emptyOffice(), await hermesEvent("acme-client"), 1_000);
    const text = JSON.stringify(publicMessages(r.state, r.changes, "generic"));
    expect(text).not.toContain("acme");
    expect(text).toContain('"name":"Hermes 1"');
  });
});
