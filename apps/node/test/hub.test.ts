import { createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { LOGIN_MAX_FAILURES, type NgantorEvent } from "@ngantor/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Hub, openWs, runUntilExit, startHub, tempDir } from "./helpers";

const TEST_TOKEN = "ngt_live_test-token-primary";
const TEST_HERMES_SECRET = "test-hermes-secret-not-real-0123456789abcdef";
const TEST_ADMIN_USER = "Rizky Ñandú 😀";
const TEST_ADMIN_PASSWORD = "correct horse battery";
const TEST_ITERATIONS = 1000;
const MARKER = "SECRET-COMMAND-MARKER";
const OUTSIDE_MARKER = "OUTSIDE-WEB-DIR-MARKER";
const HERMES_MAX_BODY_BYTES = 1_048_576;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// Same format as hashPassword in core, with few iterations so tests stay fast.
function testPasswordHash(password: string): string {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(password, salt, TEST_ITERATIONS, 32, "sha256");
  return `pbkdf2-sha256$${TEST_ITERATIONS}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

// A web dir with a sibling file that must never be served.
function makeWebDir(): string {
  const root = tempDir("ngantor-web-");
  const web = join(root, "web");
  mkdirSync(join(web, "assets"), { recursive: true });
  writeFileSync(join(web, "index.html"), "<!doctype html><title>ngantor test</title>");
  writeFileSync(join(web, "assets", "app-abc123.js"), "console.log('app');");
  writeFileSync(join(root, "package.json"), `{"marker":"${OUTSIDE_MARKER}"}`);
  return web;
}

const BASE_ENV: Record<string, string> = {
  NGANTOR_TOKEN_HASHES: sha256(TEST_TOKEN),
  NGANTOR_ADMIN_USER: TEST_ADMIN_USER,
  NGANTOR_ADMIN_PASSWORD_HASH: testPasswordHash(TEST_ADMIN_PASSWORD),
  NGANTOR_SESSION_SECRET: randomBytes(30).toString("hex"),
  NGANTOR_HERMES_SECRET: TEST_HERMES_SECRET,
};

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

const ingest = (hub: Hub, body: unknown) =>
  fetch(`${hub.url}/ingest/claude-code`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TEST_TOKEN}` },
    body: JSON.stringify(body),
  });

const login = (hub: Hub, headers: Record<string, string> = {}, password = TEST_ADMIN_PASSWORD) =>
  fetch(`${hub.url}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ username: TEST_ADMIN_USER, password }),
  });

// fetch() normalizes dot segments, so a raw request is needed to send `..` to the server.
function rawGet(hub: Hub, path: string): Promise<{ status: number; body: string }> {
  const url = new URL(hub.url);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: url.hostname, port: url.port, path, method: "GET" }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => {
        body += d;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

// fetch() cannot set Host, so a raw request stands in for a reverse proxy that keeps the browser's Host.
function rawPost(
  hub: Hub,
  path: string,
  headers: Record<string, string>,
  body = "",
): Promise<{ status: number; setCookie: string | undefined; body: string }> {
  const url = new URL(hub.url);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: url.hostname, port: url.port, path, method: "POST", headers },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d: string) => {
          text += d;
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            setCookie: res.headers["set-cookie"]?.[0],
            body: text,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

const cookiePair = (setCookie: string | null): string => setCookie?.split(";")[0] ?? "";

const countOf = (haystack: string, needle: string) => haystack.split(needle).length - 1;

describe("bun hub", () => {
  let hub: Hub;
  let webDir: string;

  beforeAll(async () => {
    webDir = makeWebDir();
    hub = await startHub({ ...BASE_ENV, NGANTOR_WEB_DIR: webDir });
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("answers /healthz", async () => {
    const res = await fetch(`${hub.url}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("serves the web app with SPA fallback and immutable hashed assets", async () => {
    const root = await fetch(`${hub.url}/`);
    expect(root.status).toBe(200);
    expect(root.headers.get("content-type")).toContain("text/html");
    expect(root.headers.get("cache-control")).toBe("no-cache");
    expect(await root.text()).toContain("ngantor test");

    const asset = await fetch(`${hub.url}/assets/app-abc123.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await asset.text()).toContain("console.log");

    const missing = await fetch(`${hub.url}/tidak/ada`);
    expect(missing.status).toBe(200);
    expect(await missing.text()).toContain("ngantor test");
  });

  it("never serves files outside the web dir", async () => {
    for (const path of [
      "/../package.json",
      "/..%2fpackage.json",
      "/assets/..%2f..%2fpackage.json",
    ]) {
      const res = await rawGet(hub, path);
      expect(res.body).not.toContain(OUTSIDE_MARKER);
    }
    expect((await rawGet(hub, "/..%2fpackage.json")).status).toBe(404);
  });

  it("ingests, sends public upsert without detail and detail activity to a session", async () => {
    const auth = await login(hub);
    expect(auth.status).toBe(204);
    const cookie = cookiePair(auth.headers.get("set-cookie"));

    const pub = await openWs(hub.url);
    const det = await openWs(hub.url, cookie);
    expect(await pub.next()).toMatchObject({ type: "snapshot", mode: "public" });
    expect(await det.next()).toMatchObject({ type: "snapshot", user: TEST_ADMIN_USER });

    const res = await ingest(
      hub,
      event({ agentId: "w1", kind: "activity", activity: "coding", detail: { command: MARKER } }),
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });

    expect(await pub.next()).toMatchObject({ type: "upsert", agent: { id: "w1" } });
    let activity: unknown;
    while (!activity) {
      const m = await det.next();
      if (m.type === "activity") activity = m;
    }
    expect(JSON.stringify(activity)).toContain(MARKER);
    for (const f of pub.frames) {
      expect(f).not.toContain(MARKER);
      expect(f).not.toContain('"detail"');
    }
    pub.close();
    det.close();
  });

  it("answers ping with pong", async () => {
    const c = await openWs(hub.url);
    await c.next();
    c.ws.send("ping");
    expect(await c.nextRaw()).toBe("pong");
    c.close();
  });

  it("lets a direct loopback client sign in over http without Secure", async () => {
    const res = await login(hub);
    expect(res.status).toBe(204);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).not.toBe("");
    expect(setCookie).not.toMatch(/;\s*Secure/i);
  });

  it("refuses an untrusted proxy and warns once", async () => {
    for (let i = 0; i < 3; i++) {
      const res = await login(hub, { "x-forwarded-for": "198.51.100.4" });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "https_required" });
    }
    const warning = "carries proxy headers but the peer is not in NGANTOR_TRUSTED_PROXIES";
    expect(countOf(hub.stderr(), warning)).toBe(1);
  });

  it("caps a Hermes body at 1 MiB", async () => {
    const res = await fetch(`${hub.url}/ingest/hermes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(HERMES_MAX_BODY_BYTES + 1),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "too_large" });
  });

  it("answers a body far over the cap with the app's own 413", async () => {
    const res = await fetch(`${hub.url}/ingest/hermes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(3 * HERMES_MAX_BODY_BYTES),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "too_large" });
  });

  it("caps a chunked Hermes body at 1 MiB", async () => {
    const chunk = new TextEncoder().encode("x".repeat(65_536));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent > HERMES_MAX_BODY_BYTES) return c.close();
        sent += chunk.byteLength;
        c.enqueue(chunk);
      },
    });
    const res = await fetch(`${hub.url}/ingest/hermes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "too_large" });
  });
});

describe("bun hub behind a trusted proxy", () => {
  let hub: Hub;

  beforeAll(async () => {
    hub = await startHub({ ...BASE_ENV, NGANTOR_TRUSTED_PROXIES: "127.0.0.1" });
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("sets a Secure cookie when the proxy forwarded https", async () => {
    const res = await login(hub, {
      "x-forwarded-proto": "https",
      "x-forwarded-for": "198.51.100.4",
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toMatch(/;\s*Secure/i);
  });

  describe("browser login through an https proxy that keeps Host", () => {
    const PUBLIC_HOST = "hub.example.com";
    const proxied = (origin: string, extra: Record<string, string> = {}) => ({
      host: PUBLIC_HOST,
      origin,
      "x-forwarded-proto": "https",
      "x-forwarded-for": "198.51.100.7",
      ...extra,
    });
    const credentials = JSON.stringify({
      username: TEST_ADMIN_USER,
      password: TEST_ADMIN_PASSWORD,
    });
    const json = { "content-type": "application/json" };

    it("accepts login and logout with the matching https Origin", async () => {
      const ok = await rawPost(
        hub,
        "/auth/login",
        proxied(`https://${PUBLIC_HOST}`, json),
        credentials,
      );
      expect(ok.status).toBe(204);
      expect(ok.setCookie).toMatch(/;\s*Secure/i);

      const out = await rawPost(hub, "/auth/logout", proxied(`https://${PUBLIC_HOST}`));
      expect(out.status).toBe(204);
      expect(out.setCookie).toMatch(/;\s*Secure/i);
    });

    it("refuses login and logout with a mismatched Origin", async () => {
      for (const origin of [`http://${PUBLIC_HOST}`, "https://evil.example.net"]) {
        const bad = await rawPost(hub, "/auth/login", proxied(origin, json), credentials);
        expect(bad.status).toBe(403);
        expect(JSON.parse(bad.body)).toEqual({ error: "bad_origin" });

        const badOut = await rawPost(hub, "/auth/logout", proxied(origin));
        expect(badOut.status).toBe(403);
        expect(JSON.parse(badOut.body)).toEqual({ error: "bad_origin" });
      }
    });
  });

  it("locks out by the forwarded client IP", async () => {
    const from = (ip: string) => ({ "x-forwarded-proto": "https", "x-forwarded-for": ip });
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
      const res = await login(hub, from("198.51.100.4"), "wrong password");
      expect(res.status).toBe(401);
    }
    const locked = await login(hub, from("198.51.100.4"), "wrong password");
    expect(locked.status).toBe(429);
    expect(await locked.json()).toEqual({ error: "locked" });

    const other = await login(hub, from("198.51.100.5"), "wrong password");
    expect(other.status).toBe(401);
    expect(await other.json()).toEqual({ error: "bad_credentials" });
  });
});

describe("bun hub lifecycle", () => {
  it("exits 0 on SIGTERM and restores state from SQLite", async () => {
    const dataDir = tempDir();
    const first = await startHub(BASE_ENV, dataDir);
    expect((await ingest(first, event({ agentId: "persist1" }))).status).toBe(202);
    expect(await first.stop("SIGTERM")).toBe(0);

    const second = await startHub(BASE_ENV, dataDir);
    try {
      const c = await openWs(second.url);
      const snap = await c.next();
      expect(snap).toMatchObject({ type: "snapshot", mode: "public" });
      expect(JSON.stringify(snap)).toContain("persist1");
      c.close();
    } finally {
      expect(await second.stop("SIGINT")).toBe(0);
    }
  });

  it("keeps machine tokens across a restart until they are revoked", async () => {
    const dataDir = tempDir();
    const first = await startHub(BASE_ENV, dataDir);
    const post = (hub: Hub, path: string, body: unknown, headers: Record<string, string>) =>
      fetch(`${hub.url}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const cookie = cookiePair((await login(first)).headers.get("set-cookie"));
    const created = await post(first, "/auth/tokens", { name: "laptop" }, { cookie });
    expect(created.status).toBe(201);
    const { id, token } = (await created.json()) as { id: string; token: string };
    expect(await first.stop()).toBe(0);

    const second = await startHub(BASE_ENV, dataDir);
    try {
      const authorization = `Bearer ${token}`;
      const send = () => post(second, "/ingest/claude-code", event(), { authorization });
      expect((await send()).status).toBe(202);
      const revoked = await post(second, "/auth/tokens/revoke", { id }, { cookie });
      expect(revoked.status).toBe(204);
      expect((await send()).status).toBe(401);
    } finally {
      await second.stop();
    }
  });

  it("closes open sockets with 1001 on shutdown", async () => {
    const hub = await startHub(BASE_ENV);
    const c = await openWs(hub.url);
    await c.next();
    const closed = new Promise<number>((resolve) =>
      c.ws.addEventListener("close", (e) => resolve(e.code)),
    );
    expect(await hub.stop("SIGTERM")).toBe(0);
    expect(await closed).toBe(1001);
  });

  it("does not wait past the grace period for a stalled request", async () => {
    const hub = await startHub(BASE_ENV);
    const { hostname, port } = new URL(hub.url);
    const socket = connect(Number(port), hostname);
    socket.on("error", () => {});
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    // The promised body never arrives, so the request stays in flight.
    socket.write(
      "POST /ingest/claude-code HTTP/1.1\r\nHost: hub\r\nContent-Length: 100\r\n\r\nabc",
    );
    await new Promise((r) => setTimeout(r, 300));
    const started = Date.now();
    const late = new Promise<string>((r) => setTimeout(() => r("still running"), 9_000));
    const code = await Promise.race([hub.stop("SIGTERM"), late]);
    if (code === "still running") await hub.stop("SIGKILL");
    socket.destroy();
    expect(code).toBe(0);
    expect(Date.now() - started).toBeLessThan(9_000);
  });

  it("refuses an invalid NGANTOR_TRUSTED_PROXIES entry", async () => {
    const { code, stderr } = await runUntilExit({
      ...BASE_ENV,
      NGANTOR_TRUSTED_PROXIES: "127.0.0.1,10.0.0.0/33",
    });
    expect(code).toBe(1);
    expect(stderr).toContain("10.0.0.0/33");
  });

  it("refuses a data dir that is a regular file", async () => {
    const file = join(tempDir(), "not-a-dir");
    writeFileSync(file, "x");
    const { code, stderr } = await runUntilExit(BASE_ENV, file);
    expect(code).toBe(1);
    expect(stderr).toContain(file);
  });
});
