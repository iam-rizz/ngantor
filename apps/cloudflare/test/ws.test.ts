import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import type { NgantorEvent, OfficeState, ServerMessage } from "@ngantor/core";
import { describe, expect, it } from "vitest";

const { TEST_TOKEN } = env;
const MARKER = "SECRET-MARKER-9f3a";
const FIVE_MINUTES_MS = 5 * 60_000;

const event = (over: Partial<NgantorEvent> = {}): NgantorEvent => ({
  v: 1,
  source: "claude-code",
  agentId: "a1",
  parentId: null,
  kind: "session.start",
  label: { name: "Dewi", project: "ngantor" },
  ts: new Date().toISOString(),
  ...over,
});

const ingest = (body: unknown) =>
  exports.default.fetch("https://hub.test/ingest/claude-code", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TEST_TOKEN}` },
    body: JSON.stringify(body),
  });

const office = () => env.OFFICE.get(env.OFFICE.idFromName("default"));

interface Client {
  ws: WebSocket;
  frames: string[];
  next(): Promise<ServerMessage>;
}

async function connect(): Promise<Client> {
  const res = await exports.default.fetch("https://hub.test/ws", {
    headers: { Upgrade: "websocket" },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket;
  if (!ws) throw new Error("no websocket on response");
  const frames: string[] = [];
  const waiters: Array<() => void> = [];
  let cursor = 0;
  ws.addEventListener("message", (e) => {
    frames.push(String(e.data));
    for (const w of waiters.splice(0)) w();
  });
  ws.accept();
  return {
    ws,
    frames,
    async next() {
      while (cursor >= frames.length) {
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
      return JSON.parse(frames[cursor++] ?? "null") as ServerMessage;
    },
  };
}

describe("public websocket", () => {
  it("rejects non-upgrade requests", async () => {
    const res = await exports.default.fetch("https://hub.test/ws");
    expect(res.status).toBe(426);
    expect(await res.json()).toEqual({ error: "upgrade_required" });
  });

  it("new client receives snapshot", async () => {
    const c = await connect();
    expect(await c.next()).toEqual({
      v: 1,
      type: "snapshot",
      mode: "public",
      agents: expect.any(Array),
    });
    c.ws.close();
  });

  it("ingest broadcasts upsert to connected clients", async () => {
    const c = await connect();
    await c.next();
    expect((await ingest(event({ agentId: "b1" }))).status).toBe(202);
    const msg = await c.next();
    expect(msg).toMatchObject({ type: "upsert", agent: { id: "b1", name: "Dewi" } });
    c.ws.close();
  });

  it("public socket never receives detail", async () => {
    const c = await connect();
    await c.next();
    await ingest(
      event({
        agentId: "d1",
        kind: "activity",
        activity: "coding",
        detail: { command: MARKER },
      }),
    );
    await c.next();
    expect(c.frames.length).toBeGreaterThan(1);
    for (const f of c.frames) {
      expect(f).not.toContain(MARKER);
      expect(f).not.toContain('"detail"');
    }
    c.ws.close();
  });

  it("alarm turns agent idle", async () => {
    const c = await connect();
    await c.next();
    await ingest(event({ agentId: "idle1" }));
    await c.next();
    await runInDurableObject(office(), async (inst, state) => {
      const holder = inst as unknown as { state: OfficeState };
      const agent = holder.state.agents.idle1;
      if (!agent) throw new Error("agent missing");
      const old = Date.now() - FIVE_MINUTES_MS - 1000;
      const aged = {
        ...holder.state,
        agents: { ...holder.state.agents, idle1: { ...agent, lastEventAt: old } },
      };
      await state.storage.put("state", aged);
      holder.state = aged;
    });
    expect(await runDurableObjectAlarm(office())).toBe(true);
    let msg = await c.next();
    while (!(msg.type === "upsert" && msg.agent.id === "idle1" && msg.agent.status === "idle")) {
      msg = await c.next();
    }
    c.ws.close();
  });

  it("alarm is scheduled at nextDeadline", async () => {
    await ingest(event({ agentId: "sched1" }));
    const alarm = await runInDurableObject(office(), (_i, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();
    expect(alarm as number).toBeGreaterThan(Date.now());
    expect(alarm as number).toBeLessThanOrEqual(Date.now() + FIVE_MINUTES_MS + 1000);
  });
});
