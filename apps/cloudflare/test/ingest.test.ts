import { createExecutionContext, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { createHmac } from "node:crypto";
import {
  hermesIpKey,
  type NgantorEvent,
  type OfficeState,
  SESSION_COOKIE,
  type ServerMessage,
  sha256Hex,
  signSession,
} from "@ngantor/core";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

const { TEST_TOKEN, TEST_TOKEN_2 } = env;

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

const post = (path: string, body: unknown, token: string | null = TEST_TOKEN) =>
  exports.default.fetch(`https://hub.test${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const office = () => env.OFFICE.get(env.OFFICE.idFromName("default"));
const storedState = (stub = office()) =>
  runInDurableObject(stub, (_i, state) => state.storage.get<OfficeState>("state"));

describe("ingest", () => {
  it("answers /healthz", async () => {
    const res = await exports.default.fetch("https://hub.test/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("accepts valid event with valid token", async () => {
    const res = await post("/ingest/claude-code", event());
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });
    const state = await storedState();
    expect(Object.keys(state?.agents ?? {})).toEqual(["a1"]);
  });

  it("rejects missing or revoked token", async () => {
    const none = await post("/ingest/claude-code", event(), null);
    expect(none.status).toBe(401);
    expect(await none.json()).toEqual({ error: "unauthorized" });
    const revoked = await post("/ingest/claude-code", event(), "ngt_live_revoked");
    expect(revoked.status).toBe(401);
  });

  it("rejects body over 8 KB", async () => {
    const res = await post("/ingest/claude-code", "x".repeat(8193));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "too_large" });
  });

  it("rejects oversized body without trusting Content-Length", async () => {
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode("x".repeat(9000)));
        c.close();
      },
    });
    const res = await exports.default.fetch("https://hub.test/ingest/claude-code", {
      method: "POST",
      headers: { authorization: `Bearer ${TEST_TOKEN}` },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
  });

  it("rejects stale event with stale_event", async () => {
    const ts = new Date(Date.now() - 10 * 60_000).toISOString();
    const res = await post("/ingest/claude-code", event({ ts }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "stale_event" });
  });

  it("rejects malformed JSON as invalid", async () => {
    const res = await post("/ingest/claude-code", "{not json");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid" });
  });

  it("claude-code route rejects other source", async () => {
    const res = await post("/ingest/claude-code", event({ source: "generic" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "wrong_source" });
  });

  it("generic route fills in a missing source", async () => {
    const { source: _s, ...rest } = event({ agentId: "gen1" });
    const res = await post("/ingest/generic", rest);
    expect(res.status).toBe(202);
    expect((await storedState())?.agents.gen1?.source).toBe("generic");
  });

  // The bucket refills on the real clock, so a slow runner can earn a token back during a 21-request
  // burst. The exact cut-off is covered with a fake clock in core; this checks the hub enforces it.
  it("a burst beyond 20 events per second is rate limited", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 40; i++) {
      const res = await post("/ingest/claude-code", event({ kind: "activity" }), TEST_TOKEN_2);
      codes.push(res.status);
    }
    expect(codes.slice(0, 20).every((c) => c === 202)).toBe(true);
    expect(codes).toContain(429);
    expect(codes.every((c) => c === 202 || c === 429)).toBe(true);
  });

  it("state survives DO restart", async () => {
    await post("/ingest/claude-code", event({ agentId: "keep" }));
    await evictDurableObject(office());
    const fresh = office();
    expect(Object.keys((await storedState(fresh))?.agents ?? {})).toContain("keep");
    const res = await post("/ingest/claude-code", event({ agentId: "later" }));
    expect(res.status).toBe(202);
    const ids = Object.keys((await storedState(office()))?.agents ?? {});
    expect(ids).toEqual(expect.arrayContaining(["keep", "later"]));
  });
});

describe("hermes", () => {
  const { TEST_HERMES_SECRET, TEST_ADMIN_USER, NGANTOR_SESSION_SECRET } = env;
  const sign = (body: Uint8Array | string, secret = TEST_HERMES_SECRET) =>
    `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  const payload = (over: Record<string, unknown> = {}) => ({
    hook_event_name: "pre_tool_call",
    profile: "default",
    tool_name: "terminal",
    tool_input: { command: "cat ~/.env" },
    session_id: "s1",
    cwd: "/home/u/proj",
    extra: {},
    delivery_id: "d1",
    timestamp: new Date().toISOString(),
    ...over,
  });
  const hermes = (
    body: Uint8Array | string,
    headers: Record<string, string> = { "x-hermes-signature-256": sign(body) },
    e: Env = env,
    query = "",
  ) =>
    worker.fetch(
      new Request(`https://hub.test/ingest/hermes${query}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
      }),
      e,
      createExecutionContext(),
    );
  const signed = (obj: unknown) => hermes(JSON.stringify(obj));

  it("is disabled without a secret, or with a short one", async () => {
    const body = JSON.stringify(payload());
    for (const secret of [undefined, "x".repeat(31)]) {
      const res = await hermes(
        body,
        { "x-hermes-signature-256": sign(body, secret ?? "y".repeat(40)) },
        { ...env, NGANTOR_HERMES_SECRET: secret },
      );
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "hermes_disabled" });
    }
  });

  it("rejects a missing or wrong signature, and does not accept Bearer", async () => {
    const body = JSON.stringify(payload());
    const wrong = await hermes(body, { "x-hermes-signature-256": sign(body, "z".repeat(40)) });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: "unauthorized" });
    expect((await hermes(body, {})).status).toBe(401);
    expect((await hermes(body, { authorization: `Bearer ${TEST_TOKEN}` })).status).toBe(401);
  });

  it("accepts a signed pre_tool_call and shows it on the detail socket only", async () => {
    const cookie = `${SESSION_COOKIE}=${await signSession(
      TEST_ADMIN_USER,
      NGANTOR_SESSION_SECRET ?? "",
      Date.now(),
    )}`;
    const open = async (headers: Record<string, string>) => {
      const res = await worker.fetch(
        new Request("https://hub.test/ws", { headers: { Upgrade: "websocket", ...headers } }),
        env,
        createExecutionContext(),
      );
      const ws = res.webSocket;
      if (!ws) throw new Error("no websocket");
      const frames: string[] = [];
      ws.addEventListener("message", (e) => frames.push(String(e.data)));
      ws.accept();
      return { ws, frames };
    };
    const det = await open({ Cookie: cookie });
    const pub = await open({});

    const res = await signed(payload());
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });

    await expect
      .poll(() => det.frames.some((f) => (JSON.parse(f) as ServerMessage).type === "activity"))
      .toBe(true);
    const upsert = det.frames
      .map((f) => JSON.parse(f) as ServerMessage)
      .find((m) => m.type === "upsert");
    const id = `hermes:${(await sha256Hex("default")).slice(0, 12)}`;
    expect(JSON.stringify(upsert)).toContain(`"${id}"`);
    expect(JSON.stringify(upsert)).toContain('"command"');
    expect(det.frames.join("")).toContain('"tool":"terminal"');
    for (const f of pub.frames) {
      expect(f).not.toContain('"detail"');
      expect(f).not.toContain("terminal");
    }
    expect(Object.keys((await storedState())?.agents ?? {})).toContain(id);
    det.ws.close();
    pub.ws.close();
  });

  const idOf = async (input: string) => `hermes:${(await sha256Hex(input)).slice(0, 12)}`;
  const signedWith = (obj: unknown, query: string, extra: Record<string, string> = {}) => {
    const body = JSON.stringify(obj);
    return hermes(body, { "x-hermes-signature-256": sign(body), ...extra }, env, query);
  };

  it("keys the character by ?host= and names it after the host", async () => {
    const res = await signedWith(payload({ profile: "bot2" }), "?host=srv1");
    expect(res.status).toBe(202);
    const agent = (await storedState())?.agents[await idOf("h:srv1/bot2")];
    expect(agent?.label.name).toBe("Hermes · srv1/bot2");
  });

  it("rejects an invalid ?host= after the signature check", async () => {
    for (const q of ["?host=Pro%20Host", "?host=", `?host=${"a".repeat(25)}`, "?host=a%2Fb"]) {
      const res = await signedWith(payload(), q);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_host" });
    }
    const unsigned = await hermes(JSON.stringify(payload()), {}, env, "?host=Bad");
    expect(unsigned.status).toBe(401);
  });

  it("falls back to a keyed hash of the sender IP and never stores the IP", async () => {
    const ip = "198.51.100.23";
    const res = await signedWith(payload(), "", { "cf-connecting-ip": ip });
    expect(res.status).toBe(202);
    const key = await hermesIpKey(ip, env.NGANTOR_HERMES_SECRET ?? "");
    const state = await storedState();
    const agent = state?.agents[await idOf(`i:${key}/default`)];
    expect(agent?.label.name).toBe(`Hermes · ip-${key.slice(0, 4)}`);
    expect(JSON.stringify(state)).not.toContain(ip);
  });

  it("prefers ?host= over the sender IP", async () => {
    const res = await signedWith(payload(), "?host=prohost", {
      "cf-connecting-ip": "198.51.100.24",
    });
    expect(res.status).toBe(202);
    expect((await storedState())?.agents[await idOf("h:prohost/default")]).toBeDefined();
  });

  it("ignores post_tool_call without touching state", async () => {
    const before = JSON.stringify(await storedState());
    const res = await signed(payload({ hook_event_name: "post_tool_call" }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ignored: true });
    expect(JSON.stringify(await storedState())).toBe(before);
  });

  it("rejects a stale timestamp", async () => {
    const ts = new Date(Date.now() - 10 * 60_000).toISOString();
    const res = await signed(payload({ timestamp: ts }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "stale_event" });
  });

  it("returns 413 above the 1 MiB Hermes cap, before checking the signature", async () => {
    const res = await hermes("x".repeat(1_048_577), { "x-hermes-signature-256": "sha256=bad" });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "too_large" });
  });

  it("returns 413 for a chunked body above the cap without a content-length", async () => {
    const chunk = new TextEncoder().encode("x".repeat(65_536));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (sent >= 17) return ctrl.close();
        sent++;
        ctrl.enqueue(chunk);
      },
    });
    const res = await worker.fetch(
      new Request("https://hub.test/ingest/hermes", {
        method: "POST",
        headers: { "x-hermes-signature-256": "sha256=bad" },
        body,
        // @ts-expect-error duplex is required for a streaming body in workerd but missing from the type
        duplex: "half",
      }),
      env,
      createExecutionContext(),
    );
    expect(res.status).toBe(413);
  });

  it("accepts a signed pre_llm_call that carries a large conversation", async () => {
    const turn = { role: "user", content: "y".repeat(1000) };
    const res = await signed(
      payload({
        hook_event_name: "pre_llm_call",
        profile: "big-convo",
        tool_name: null,
        tool_input: null,
        extra: { user_message: "halo", conversation_history: Array(200).fill(turn) },
      }),
    );
    expect(res.status).toBe(202);
    const agents = Object.values((await storedState())?.agents ?? {});
    const agent = agents.find((a) => a.label.name === "Hermes · big-convo");
    expect(agent?.status).toBe("message");
  });

  it("gives 400 invalid, never 401 or 500, for a signed body that is not UTF-8", async () => {
    const bytes = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
    const res = await hermes(bytes);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid" });
  });

  it("gives 400 invalid for signed non-JSON and for a payload without a hook name", async () => {
    expect((await hermes("{nope")).status).toBe(400);
    expect((await signed({ profile: "x" })).status).toBe(400);
  });
});
