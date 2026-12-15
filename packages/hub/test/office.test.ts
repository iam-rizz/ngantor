import {
  applyEvent,
  emptyOffice,
  IDLE_AFTER_MS,
  LOGIN_MAX_FAILURES,
  type LoginFailures,
  type NgantorEvent,
  nextDeadline,
  type OfficeState,
  type ServerMessage,
} from "@ngantor/core";
import { describe, expect, it } from "vitest";
import {
  type Channel,
  EVENTS_PER_SECOND,
  type HubSocket,
  type KvStore,
  LOGIN_FAILURES_KEY,
  MACHINE_TOKENS_KEY,
  MAX_MACHINE_TOKENS,
  type OfficeConfig,
  OfficeCore,
  type Scheduler,
  type SocketSet,
  STATE_KEY,
  WS_CLOSE_SESSION_EXPIRED,
} from "../src/index";

const T0 = Date.parse("2026-12-07T10:00:00Z");
const ADMIN = "rizz";
const MARKER = "SECRET-MARKER-9f3a";

const event = (at: number, over: Partial<NgantorEvent> = {}): NgantorEvent => ({
  v: 1,
  source: "claude-code",
  agentId: "a1",
  parentId: null,
  kind: "session.start",
  label: { name: "Dewi", project: "ngantor" },
  detail: { cmd: MARKER },
  ts: new Date(at).toISOString(),
  ...over,
});

class FakeStore implements KvStore {
  readonly data = new Map<string, unknown>();
  readonly puts: Array<{ key: string; value: unknown }> = [];
  failPuts = false;

  async get<T>(key: string): Promise<T | undefined> {
    return this.data.get(key) as T | undefined;
  }

  async put(key: string, value: unknown): Promise<void> {
    if (this.failPuts) throw new Error("storage down");
    this.puts.push({ key, value });
    this.data.set(key, structuredClone(value));
  }
}

class FakeScheduler implements Scheduler {
  readonly calls: Array<number | null> = [];
  async set(at: number | null): Promise<void> {
    this.calls.push(at);
  }
}

class FakeSocket implements HubSocket {
  readonly frames: string[] = [];
  closed: { code: number; reason?: string } | null = null;
  constructor(readonly exp: number | null = null) {}
  send(text: string): void {
    this.frames.push(text);
  }
  close(code: number, reason?: string): void {
    this.closed = { code, reason };
  }
  messages(): ServerMessage[] {
    return this.frames.map((f) => JSON.parse(f) as ServerMessage);
  }
}

class FakeSockets implements SocketSet {
  private readonly byChannel: Record<Channel, FakeSocket[]> = { public: [], detail: [] };
  add(socket: FakeSocket, channel: Channel): FakeSocket {
    this.byChannel[channel].push(socket);
    return socket;
  }
  list(channel: Channel): Iterable<HubSocket> {
    return this.byChannel[channel].filter((s) => s.closed === null);
  }
}

function setup(config: Partial<OfficeConfig> = {}) {
  const clock = { now: T0 };
  const store = new FakeStore();
  const scheduler = new FakeScheduler();
  const sockets = new FakeSockets();
  const core = new OfficeCore({
    store,
    scheduler,
    sockets,
    config: { labels: "project", adminUser: ADMIN, now: () => clock.now, ...config },
  });
  const connect = (channel: Channel, exp: number | null = null) => {
    const socket = sockets.add(new FakeSocket(exp), channel);
    core.open(socket, channel);
    return socket;
  };
  return { clock, store, scheduler, sockets, core, connect };
}

const types = (s: FakeSocket) => s.messages().map((m) => m.type);

describe("OfficeCore.load", () => {
  it("restores state and login failures, then schedules the next deadline", async () => {
    const { state } = applyEvent(emptyOffice(), event(T0), T0);
    const failures: LoginFailures = { "203.0.113.7": Array(LOGIN_MAX_FAILURES).fill(T0) };
    const { store, scheduler, core, connect } = setup();
    store.data.set(STATE_KEY, state);
    store.data.set(LOGIN_FAILURES_KEY, failures);

    await core.load();

    expect(scheduler.calls).toEqual([nextDeadline(state)]);
    const snap = connect("public").messages()[0];
    expect(snap).toMatchObject({ type: "snapshot", mode: "public" });
    expect(snap?.type === "snapshot" ? snap.agents.map((a) => a.id) : []).toEqual(["a1"]);
    expect((await core.checkLogin("203.0.113.7")).locked).toBe(true);
  });

  it("schedules nothing for an empty office", async () => {
    const { scheduler, core } = setup();
    await core.load();
    expect(scheduler.calls).toEqual([null]);
  });

  it("keeps attacker-shaped IP keys off Object.prototype", async () => {
    const { store, core } = setup();
    store.data.set(LOGIN_FAILURES_KEY, { constructor: [T0] });
    await core.load();
    expect((await core.checkLogin("__proto__")).locked).toBe(false);
    expect((await core.checkLogin("constructor")).locked).toBe(false);
  });
});

describe("OfficeCore.ingest", () => {
  it("persists once and broadcasts redacted public and full detail frames", async () => {
    const { clock, store, scheduler, core, connect } = setup();
    await core.load();
    const pub = connect("public");
    const det = connect("detail", T0 + 60_000);
    scheduler.calls.length = 0;

    expect(await core.ingest(event(T0), "cred-1")).toBe("ok");

    expect(store.puts.filter((p) => p.key === STATE_KEY)).toHaveLength(1);
    expect(types(pub)).toEqual(["snapshot", "upsert"]);
    expect(pub.frames.join("")).not.toContain('"detail"');
    expect(pub.frames.join("")).not.toContain(MARKER);
    expect(types(det)).toEqual(["snapshot", "upsert", "activity"]);
    expect(det.frames.at(-1)).toContain(MARKER);
    expect(scheduler.calls).toHaveLength(1);
    expect(scheduler.calls[0]).toBeGreaterThan(clock.now);
  });

  it("rejects without touching memory or clients when the write fails", async () => {
    const { store, core, connect } = setup();
    await core.load();
    const before = connect("detail", T0 + 60_000).messages()[0];
    const pub = connect("public");
    const det = connect("detail", T0 + 60_000);
    store.failPuts = true;

    await expect(core.ingest(event(T0), "cred-1")).rejects.toThrow("storage down");

    expect(pub.frames).toHaveLength(1);
    expect(det.frames).toHaveLength(1);
    expect(connect("detail", T0 + 60_000).messages()[0]).toEqual(before);
  });

  it("keeps both agents when two events arrive in the same turn", async () => {
    const { store, core, connect } = setup();
    await core.load();
    await Promise.all([
      core.ingest(event(T0, { agentId: "a1" }), "c"),
      core.ingest(event(T0, { agentId: "a2" }), "c"),
    ]);
    const snap = connect("public").messages()[0];
    const ids = snap?.type === "snapshot" ? snap.agents.map((a) => a.id).sort() : [];
    expect(ids).toEqual(["a1", "a2"]);
    expect(Object.keys((store.data.get(STATE_KEY) as OfficeState).agents).sort()).toEqual(ids);
  });

  it("keeps serving queued events after one write fails", async () => {
    const { store, core } = setup();
    await core.load();
    const put = store.put.bind(store);
    store.put = async () => {
      store.put = put;
      throw new Error("storage down");
    };
    const results = await Promise.allSettled([
      core.ingest(event(T0, { agentId: "a1" }), "c"),
      core.ingest(event(T0, { agentId: "a2" }), "c"),
    ]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
    expect(Object.keys(core.state.agents)).toEqual(["a2"]);
  });

  it("rate-limits the 21st event in one second from the same credential", async () => {
    const { core } = setup();
    await core.load();
    for (let i = 0; i < EVENTS_PER_SECOND; i++) {
      expect(await core.ingest(event(T0, { kind: "activity", activity: "coding" }), "c")).toBe(
        "ok",
      );
    }
    expect(await core.ingest(event(T0), "c")).toBe("rate_limited");
    expect(await core.ingest(event(T0), "other")).toBe("ok");
  });

  it("closes a detail socket that expired between two events and skips that frame", async () => {
    const { clock, core, connect } = setup();
    await core.load();
    const det = connect("detail", T0 + 1_000);
    await core.ingest(event(T0), "c");
    const seen = det.frames.length;

    clock.now = T0 + 1_000;
    await core.ingest(event(clock.now, { kind: "activity", activity: "coding" }), "c");

    expect(det.closed).toEqual({ code: WS_CLOSE_SESSION_EXPIRED, reason: "session_expired" });
    expect(det.frames).toHaveLength(seen);
  });
});

describe("OfficeCore.open", () => {
  it("closes an already expired detail socket without a snapshot", async () => {
    const { core, connect } = setup();
    await core.load();
    const det = connect("detail", T0 - 1);
    expect(det.closed).toEqual({ code: WS_CLOSE_SESSION_EXPIRED, reason: "session_expired" });
    expect(det.frames).toEqual([]);
  });

  it("sends a detail snapshot for the admin while the session is valid", async () => {
    const { core, connect } = setup();
    await core.load();
    const det = connect("detail", T0 + 60_000);
    expect(det.closed).toBeNull();
    expect(det.messages()).toEqual([
      { v: 1, type: "snapshot", mode: "detail", user: ADMIN, agents: [], activity: [] },
    ]);
  });

  it("treats detail as public when there is no admin user or no expiry", async () => {
    const noAdmin = setup({ adminUser: undefined });
    await noAdmin.core.load();
    expect(noAdmin.connect("detail", T0 + 60_000).messages()[0]).toMatchObject({
      mode: "public",
    });

    const noExp = setup();
    await noExp.core.load();
    expect(noExp.connect("detail", null).messages()[0]).toMatchObject({ mode: "public" });
  });

  it("uses generic names with an ordinal in the public snapshot when labels are generic", async () => {
    const { core, connect } = setup({ labels: "generic" });
    await core.load();
    await core.ingest(event(T0), "c");
    const snap = connect("public").messages()[0];
    expect(snap?.type === "snapshot" ? snap.agents.map((a) => a.name) : []).toEqual(["Dewi 1"]);
    expect(JSON.stringify(snap)).not.toContain("ngantor");
  });
});

describe("OfficeCore login limit", () => {
  it("records the attempt before returning and persists it", async () => {
    const { store, core } = setup();
    await core.load();
    expect(await core.checkLogin("198.51.100.4")).toEqual({ locked: false });
    expect(store.data.get(LOGIN_FAILURES_KEY)).toEqual({ "198.51.100.4": [T0] });
  });

  it("locks after the maximum number of attempts", async () => {
    const { core } = setup();
    await core.load();
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await core.checkLogin("198.51.100.4");
    expect((await core.checkLogin("198.51.100.4")).locked).toBe(true);
  });

  it("clears the IP on success", async () => {
    const { store, core } = setup();
    await core.load();
    await core.checkLogin("198.51.100.4");
    await core.loginSucceeded("198.51.100.4");
    expect(store.data.get(LOGIN_FAILURES_KEY)).toEqual({});
  });

  it("writes nothing on success for an unknown IP", async () => {
    const { store, core } = setup();
    await core.load();
    await core.loginSucceeded("198.51.100.4");
    expect(store.puts).toEqual([]);
  });
});

describe("OfficeCore.alarm", () => {
  it("runs tick, broadcasts the result and re-arms the alarm", async () => {
    const { clock, store, scheduler, core, connect } = setup();
    await core.load();
    await core.ingest(event(T0, { kind: "activity", activity: "coding" }), "c");
    const pub = connect("public");
    scheduler.calls.length = 0;

    clock.now = T0 + IDLE_AFTER_MS;
    await core.alarm();

    const saved = store.data.get(STATE_KEY) as OfficeState;
    expect(saved.agents.a1?.status).toBe("idle");
    expect(pub.messages().at(-1)).toMatchObject({ type: "upsert", agent: { status: "idle" } });
    expect(scheduler.calls).toEqual([nextDeadline(saved)]);
  });
});

describe("OfficeCore.state", () => {
  it("exposes the in-memory office and accepts an already-stored replacement", async () => {
    const { core, connect } = setup();
    await core.load();
    await core.ingest(event(T0), "c");
    const a1 = core.state.agents.a1;
    if (!a1) throw new Error("agent missing");
    const aged = { ...core.state, agents: { a1: { ...a1, lastEventAt: T0 - IDLE_AFTER_MS } } };
    core.state = aged;
    const pub = connect("public");

    await core.alarm();

    expect(pub.messages().at(-1)).toMatchObject({ type: "upsert", agent: { status: "idle" } });
  });
});

describe("OfficeCore machine tokens", () => {
  const hash = (n: number) => n.toString(16).padStart(64, "0").split("").reverse().join("");

  it("adds, lists without the hash, survives a reload and revokes", async () => {
    const { store, core } = setup();
    await core.load();
    const added = await core.addToken("laptop", hash(1));
    const id = hash(1).slice(0, 12);
    const info = { id, name: "laptop", kind: "claude-code", createdAt: new Date(T0).toISOString() };
    expect(added).toEqual({ ok: true, token: info });
    expect(await core.listTokens()).toEqual([info]);

    const next = setup();
    next.store.data.set(MACHINE_TOKENS_KEY, store.data.get(MACHINE_TOKENS_KEY));
    await next.core.load();
    expect(await next.core.hasToken(hash(1))).toBe(true);
    expect(await next.core.hasToken(hash(2))).toBe(false);
    expect(await next.core.revokeToken(id)).toBe(true);
    expect(await next.core.hasToken(hash(1))).toBe(false);
    expect(await next.core.revokeToken(id)).toBe(false);
    expect(next.store.data.get(MACHINE_TOKENS_KEY)).toEqual([]);
  });

  it("refuses a name in use, ignoring case, even for parallel requests", async () => {
    const { core } = setup();
    await core.load();
    const results = await Promise.all([
      core.addToken("Laptop", hash(1)),
      core.addToken("laptop", hash(2)),
      core.addToken("server", hash(3)),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, false, true]);
    expect(results[1]).toEqual({ ok: false, error: "name_taken" });
    expect((await core.listTokens()).map((t) => t.name)).toEqual(["Laptop", "server"]);
  });

  it("keeps Hermes secrets apart from bearer tokens and allows one name per kind", async () => {
    const { core, connect } = setup();
    await core.load();
    expect((await core.addToken("srv1", hash(1))).ok).toBe(true);
    expect(await core.addToken("srv1", hash(2), "hermes-secret-marker")).toEqual({
      ok: true,
      token: {
        id: hash(2).slice(0, 12),
        name: "srv1",
        kind: "hermes",
        createdAt: new Date(T0).toISOString(),
      },
    });
    expect((await core.addToken("srv1", hash(3), "x")).ok).toBe(false);
    expect(await core.hasToken(hash(2))).toBe(false);
    expect(await core.hermesMachine(hash(2).slice(0, 12))).toEqual({
      name: "srv1",
      secret: "hermes-secret-marker",
    });
    expect(await core.hermesMachine(hash(1).slice(0, 12))).toBeNull();
    expect(JSON.stringify(await core.listTokens())).not.toContain("hermes-secret-marker");
    expect(connect("detail", T0 + 60_000).frames.join("")).not.toContain("hermes-secret-marker");
    await core.revokeToken(hash(2).slice(0, 12));
    expect(await core.hermesMachine(hash(2).slice(0, 12))).toBeNull();
  });

  it("stops at the limit", async () => {
    const { core } = setup();
    await core.load();
    for (let i = 0; i < MAX_MACHINE_TOKENS; i++) await core.addToken(`m${i}`, hash(i + 1));
    expect(await core.addToken("one more", hash(999))).toEqual({
      ok: false,
      error: "token_limit",
    });
  });

  it("keeps a token valid when revoking could not be saved", async () => {
    const { store, core } = setup();
    await core.load();
    await core.addToken("laptop", hash(1));
    store.failPuts = true;
    await expect(core.revokeToken(hash(1).slice(0, 12))).rejects.toThrow("storage down");
    expect(await core.hasToken(hash(1))).toBe(true);
  });

  it("never sends token data to sockets", async () => {
    const { core, connect } = setup();
    await core.load();
    const sockets = [connect("public"), connect("detail", T0 + 60_000)];
    await core.addToken("machine-name-marker", hash(1));
    sockets.push(connect("public"), connect("detail", T0 + 60_000));
    expect(sockets.flatMap((s) => s.frames).join("")).not.toContain("machine-name-marker");
  });
});
