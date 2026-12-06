import {
  createExecutionContext,
  evictDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

const { TEST_ADMIN_USER, TEST_ADMIN_PASSWORD } = env;

const login = (
  body: unknown,
  ip: string,
  headers: Record<string, string> = {},
  url = "https://hub.test/auth/login",
) =>
  exports.default.fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": ip, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const good = { username: TEST_ADMIN_USER, password: TEST_ADMIN_PASSWORD };
const bad = { username: TEST_ADMIN_USER, password: "nope" };

describe("auth", () => {
  it("logs in and sets the session cookie", async () => {
    const res = await login(good, "198.51.100.1");
    expect(res.status).toBe(204);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie.startsWith("ngantor_session=")).toBe(true);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Max-Age=604800");
    expect(cookie).toContain("Secure");
  });

  it("omits Secure on a loopback http login", async () => {
    const res = await login(good, "198.51.100.8", {}, "http://localhost/auth/login");
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).not.toContain("Secure");
  });

  it("refuses login over http on a public host without recording a failure", async () => {
    const ip = "203.0.113.70";
    const res = await login(good, ip, {}, "http://hub.example/auth/login");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "https_required" });
    expect(res.headers.get("set-cookie")).toBeNull();
    for (let i = 0; i < 10; i++) {
      expect((await login(bad, ip, {}, "http://hub.example/auth/login")).status).toBe(403);
    }
    for (let i = 0; i < 5; i++) expect((await login(bad, ip)).status).toBe(401);
    expect((await login(good, ip)).status).toBe(429);
  });

  it("allows loopback hosts over http", async () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      const res = await login(good, "198.51.100.9", {}, `http://${host}/auth/login`);
      expect(res.status).toBe(204);
    }
  });

  it("rejects loopback lookalikes over http and accepts a case-folded localhost", async () => {
    for (const host of ["localhost.evil.com", "127.0.0.1.nip.io"]) {
      const res = await login(good, "198.51.100.11", {}, `http://${host}/auth/login`);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "https_required" });
    }
    const upper = await login(good, "198.51.100.11", {}, "http://LOCALHOST/auth/login");
    expect(upper.status).toBe(204);
  });

  it("does not trust a spoofed Host or X-Forwarded-Proto header", async () => {
    const res = await login(
      good,
      "198.51.100.10",
      {
        Host: "localhost",
        "X-Forwarded-Host": "localhost",
        "X-Forwarded-Proto": "https",
      },
      "http://hub.example/auth/login",
    );
    expect(res.status).toBe(403);
  });

  it("wrong password or user gives bad_credentials", async () => {
    for (const body of [bad, { ...good, username: "someone" }]) {
      const res = await login(body, "198.51.100.2");
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "bad_credentials" });
    }
  });

  it("sixth attempt is locked even with the right password", async () => {
    for (let i = 0; i < 5; i++) expect((await login(bad, "203.0.113.7")).status).toBe(401);
    const locked = await login(good, "203.0.113.7");
    expect(locked.status).toBe(429);
    expect(await locked.json()).toEqual({ error: "locked" });
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await login(good, "203.0.113.8")).status).toBe(204);
  });

  it("success clears earlier failures", async () => {
    const ip = "198.51.100.3";
    for (let i = 0; i < 4; i++) await login(bad, ip);
    expect((await login(good, ip)).status).toBe(204);
    for (let i = 0; i < 4; i++) expect((await login(bad, ip)).status).toBe(401);
    expect((await login(good, ip)).status).toBe(204);
  });

  it("login is disabled without secrets", async () => {
    const ctx = createExecutionContext();
    const req = (path: string, init?: RequestInit) => new Request(`https://hub.test${path}`, init);
    const noHash = { ...env, NGANTOR_ADMIN_PASSWORD_HASH: undefined } as unknown as Env;
    const shortSecret = { ...env, NGANTOR_SESSION_SECRET: "too-short" } as unknown as Env;
    const init = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(good),
    };
    for (const e of [noHash, shortSecret]) {
      const res = await worker.fetch(req("/auth/login", init), e, ctx);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "login_disabled" });
    }
    const ingest = await worker.fetch(
      req("/ingest/generic", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${env.TEST_TOKEN}` },
        body: JSON.stringify({
          v: 1,
          source: "generic",
          agentId: "dis1",
          parentId: null,
          kind: "session.start",
          label: { name: "Dewi", project: "ngantor" },
          ts: new Date().toISOString(),
        }),
      }),
      noHash,
      ctx,
    );
    expect(ingest.status).toBe(202);
    const ws = await worker.fetch(req("/ws", { headers: { Upgrade: "websocket" } }), noHash, ctx);
    expect(ws.status).toBe(101);
    ws.webSocket?.accept();
    ws.webSocket?.close();
    await waitOnExecutionContext(ctx);
  });

  it("rejects cross-origin, non-JSON, oversized and malformed bodies", async () => {
    const ip = "198.51.100.4";
    const cross = await login(good, ip, { Origin: "https://evil.test" });
    expect(cross.status).toBe(403);
    expect(await cross.json()).toEqual({ error: "bad_origin" });
    expect((await login(good, ip, { Origin: "https://hub.test" })).status).toBe(204);

    const text = await login(JSON.stringify(good), ip, { "content-type": "text/plain" });
    expect(text.status).toBe(415);
    expect(await text.json()).toEqual({ error: "unsupported_media_type" });

    const big = await login({ username: "a", password: "x".repeat(2000) }, ip);
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: "too_large" });

    for (const body of [
      "{not json",
      "[]",
      JSON.stringify({ username: 1, password: "x" }),
      JSON.stringify({ username: "a" }),
      JSON.stringify({ username: "a".repeat(257), password: "x" }),
    ]) {
      const res = await login(body, ip);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid" });
    }
  });

  it("logout clears the cookie", async () => {
    const res = await exports.default.fetch("https://hub.test/auth/logout", { method: "POST" });
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
    const cross = await exports.default.fetch("https://hub.test/auth/logout", {
      method: "POST",
      headers: { Origin: "https://evil.test" },
    });
    expect(cross.status).toBe(403);
  });

  it("parallel wrong logins cannot exceed the attempt limit", async () => {
    const ip = "203.0.113.60";
    const results = await Promise.all(Array.from({ length: 10 }, () => login(bad, ip)));
    const codes = results.map((r) => r.status);
    expect(codes.filter((c) => c === 401).length).toBe(5);
    expect(codes.filter((c) => c === 429).length).toBe(5);
    expect((await login(good, ip)).status).toBe(429);
  });

  it("rejects Origin null and bounds Retry-After", async () => {
    expect((await login(good, "198.51.100.5", { Origin: "null" })).status).toBe(403);
    const ip = "203.0.113.61";
    for (let i = 0; i < 5; i++) await login(bad, ip);
    const locked = await login(good, ip);
    const retry = Number(locked.headers.get("retry-after"));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(900);
  });

  it("accepts content-type parameters but not lookalikes", async () => {
    const ok = await login(good, "198.51.100.6", {
      "content-type": "Application/JSON; charset=utf-8",
    });
    expect(ok.status).toBe(204);
    const odd = await login(good, "198.51.100.6", { "content-type": "application/jsonp" });
    expect(odd.status).toBe(415);
  });

  it("is disabled for a missing user, missing secret or malformed hash", async () => {
    const ctx = createExecutionContext();
    const init = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(good),
    };
    const variants = [
      { NGANTOR_ADMIN_USER: undefined },
      { NGANTOR_SESSION_SECRET: undefined },
      { NGANTOR_ADMIN_PASSWORD_HASH: "garbage" },
      { NGANTOR_ADMIN_PASSWORD_HASH: "pbkdf2-sha256$100001$aa$bb" },
      { NGANTOR_ADMIN_PASSWORD_HASH: "pbkdf2-sha256$0$aa$bb" },
    ];
    for (const v of variants) {
      const e = { ...env, ...v } as unknown as Env;
      const res = await worker.fetch(new Request("https://hub.test/auth/login", init), e, ctx);
      expect(res.status).toBe(503);
    }
    await waitOnExecutionContext(ctx);
  });

  it("cookie attributes", async () => {
    const login204 = await login(good, "198.51.100.7");
    expect(login204.headers.get("set-cookie")).toContain("Path=/");
    const out = await exports.default.fetch("https://hub.test/auth/logout", { method: "POST" });
    const c = out.headers.get("set-cookie") ?? "";
    expect(c).toContain("HttpOnly");
    expect(c).toContain("SameSite=Lax");
  });

  it("failures survive a DO restart", async () => {
    const ip = "203.0.113.50";
    for (let i = 0; i < 5; i++) await login(bad, ip);
    await evictDurableObject(env.OFFICE.get(env.OFFICE.idFromName("default")));
    expect((await login(good, ip)).status).toBe(429);
  });
});
