import { createExecutionContext, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import {
  type NgantorEvent,
  type OfficeState,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  type ServerMessage,
  signSession,
} from "@ngantor/core";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

const { TEST_TOKEN, TEST_ADMIN_USER, TEST_ADMIN_PASSWORD, NGANTOR_SESSION_SECRET } = env;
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
  closed: Promise<{ code: number; reason: string }>;
  next(): Promise<ServerMessage>;
}

const sessionCookie = async (now = Date.now()) =>
  `${SESSION_COOKIE}=${await signSession(TEST_ADMIN_USER, NGANTOR_SESSION_SECRET ?? "", now)}`;

async function connect(
  headers: Record<string, string> = {},
  fetcher: (req: Request) => Response | Promise<Response> = (req) => exports.default.fetch(req),
): Promise<Client> {
  const res = await fetcher(
    new Request("https://hub.test/ws", { headers: { Upgrade: "websocket", ...headers } }),
  );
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
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.addEventListener("close", (e) => resolve({ code: e.code, reason: e.reason }));
  });
  ws.accept();
  return {
    ws,
    frames,
    closed,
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

describe("detail websocket", () => {
  it("cookie holder gets a detail snapshot with user and activity", async () => {
    await ingest(event({ agentId: "snap1", kind: "activity", activity: "coding" }));
    const c = await connect({ Cookie: await sessionCookie() });
    const snap = await c.next();
    expect(snap).toMatchObject({ type: "snapshot", mode: "detail", user: TEST_ADMIN_USER });
    if (snap.type !== "snapshot" || snap.mode !== "detail") throw new Error("not detail");
    expect(snap.activity.some((a) => a.agentId === "snap1")).toBe(true);
    c.ws.close();
  });

  it("public and detail clients each get their own stream", async () => {
    const pub = await connect();
    const det = await connect({ Cookie: await sessionCookie() });
    await pub.next();
    await det.next();
    await ingest(
      event({
        agentId: "split1",
        kind: "activity",
        activity: "coding",
        detail: { command: MARKER },
      }),
    );
    const seen: string[] = [];
    while (!(seen.includes("upsert") && seen.includes("activity"))) {
      const m = await det.next();
      seen.push(m.type);
      if (m.type === "upsert") expect(JSON.stringify(m)).toContain(MARKER);
      if (m.type === "activity") expect(JSON.stringify(m)).toContain(MARKER);
    }
    await pub.next();
    for (const f of pub.frames) {
      expect(f).not.toContain(MARKER);
      expect(f).not.toContain('"detail"');
      expect(f).not.toContain('"activity"');
      expect(f).not.toContain('"user"');
    }
    pub.ws.close();
    det.ws.close();
  });

  it("an admin name outside Latin-1 logs in and gets its detail snapshot", async () => {
    expect(TEST_ADMIN_USER).toBe("Rizky Ñandú 😀");
    const res = await exports.default.fetch("https://hub.test/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "CF-Connecting-IP": "203.0.113.77" },
      body: JSON.stringify({ username: TEST_ADMIN_USER, password: TEST_ADMIN_PASSWORD }),
    });
    expect(res.status).toBe(204);
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true);
    const c = await connect({ Cookie: cookie });
    const snap = await c.next();
    expect(snap).toMatchObject({ type: "snapshot", mode: "detail" });
    if (snap.type !== "snapshot" || snap.mode !== "detail") throw new Error("not detail");
    expect(snap.user).toBe(TEST_ADMIN_USER);
    c.ws.close();
  });

  it("forged channel headers are ignored", async () => {
    const c = await connect({
      "X-Ngantor-Channel": "detail",
      "x-ngantor-session-exp": String(Date.now() + 60_000),
    });
    const snap = await c.next();
    expect(snap).toMatchObject({ type: "snapshot", mode: "public" });
    expect(JSON.stringify(snap)).not.toContain('"user"');
    c.ws.close();
  });

  it("invalid or expired cookie falls back to public", async () => {
    const expired = await sessionCookie(Date.now() - SESSION_TTL_MS - 1000);
    const tampered = `${await sessionCookie()}x`;
    for (const cookie of [expired, tampered, `${SESSION_COOKIE}=garbage`]) {
      const c = await connect({ Cookie: cookie });
      expect(await c.next()).toMatchObject({ type: "snapshot", mode: "public" });
      c.ws.close();
    }
  });

  it("expired detail socket is closed with 4001 before the next broadcast", async () => {
    const c = await connect({ Cookie: await sessionCookie(Date.now() - SESSION_TTL_MS + 1000) });
    expect(await c.next()).toMatchObject({ mode: "detail" });
    await new Promise((r) => setTimeout(r, 1500));
    await ingest(event({ agentId: "late1" }));
    expect(await c.closed).toEqual({ code: 4001, reason: "session_expired" });
    expect(c.frames).toHaveLength(1);
  });

  it("without login secrets every client is public", async () => {
    const cookie = await sessionCookie();
    const ctx = createExecutionContext();
    const bare = { ...env, NGANTOR_SESSION_SECRET: undefined } as unknown as Env;
    const c = await connect({ Cookie: cookie }, (req) => worker.fetch(req, bare, ctx));
    expect(await c.next()).toMatchObject({ type: "snapshot", mode: "public" });
    c.ws.close();
  });

  it("activity is sent for accepted events even without state changes", async () => {
    const det = await connect({ Cookie: await sessionCookie() });
    await det.next();
    await ingest(event({ agentId: "nochg1" }));
    await ingest(event({ agentId: "nochg1", kind: "activity", activity: "coding" }));
    await ingest(event({ agentId: "nochg1", kind: "activity", activity: "coding" }));
    let activities = 0;
    while (activities < 3) {
      if ((await det.next()).type === "activity") activities++;
    }
    // an ignored event (end of unknown agent) produces nothing
    await ingest(event({ agentId: "ghost", kind: "session.end" }));
    await ingest(event({ agentId: "nochg1", kind: "session.end" }));
    let msg = await det.next();
    while (msg.type !== "activity") msg = await det.next();
    expect(msg).toMatchObject({ item: { agentId: "nochg1", kind: "session.end" } });
    det.ws.close();
  });
});

describe("activity feed duplicates", () => {
  const countFor = (frames: string[], agentId: string, type: string) =>
    frames.filter((f) => {
      const m = JSON.parse(f) as ServerMessage;
      if (m.type === "activity") return type === "activity" && m.item.agentId === agentId;
      if (m.type === "snapshot" && m.mode === "detail") {
        return type === "snapshot" && m.activity.some((a) => a.agentId === agentId);
      }
      return false;
    }).length;

  it("one event shows once live and once in each fresh snapshot", async () => {
    const det = await connect({ Cookie: await sessionCookie() });
    await det.next();
    // The second event changes nothing, so recent is updated in memory only.
    await ingest(event({ agentId: "dup1" }));
    await ingest(event({ agentId: "dup1", kind: "activity", activity: "coding" }));
    await ingest(event({ agentId: "dup1", kind: "activity", activity: "coding" }));
    let seen = 0;
    while (seen < 3) if ((await det.next()).type === "activity") seen++;
    expect(countFor(det.frames, "dup1", "activity")).toBe(3);
    det.ws.close();

    for (let i = 0; i < 2; i++) {
      const again = await connect({ Cookie: await sessionCookie() });
      const snap = await again.next();
      if (snap.type !== "snapshot" || snap.mode !== "detail") throw new Error("not detail");
      expect(snap.activity.filter((a) => a.agentId === "dup1")).toHaveLength(3);
      again.ws.close();
    }
  });
});

describe("heartbeat", () => {
  it("answers ping with pong", async () => {
    const sockets: Record<string, string>[] = [{}, { Cookie: await sessionCookie() }];
    for (const headers of sockets) {
      const c = await connect(headers);
      await c.next();
      c.ws.send("ping");
      while (c.frames.length < 2) await new Promise((r) => setTimeout(r, 10));
      expect(c.frames[1]).toBe("pong");
      c.ws.close();
    }
  });
});
