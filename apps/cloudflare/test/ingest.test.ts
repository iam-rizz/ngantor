import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import type { NgantorEvent, OfficeState } from "@ngantor/core";
import { describe, expect, it } from "vitest";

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
