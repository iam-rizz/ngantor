import { createHmac } from "node:crypto";
import {
  hashPassword,
  hermesIpKey,
  type NgantorEvent,
  SESSION_COOKIE,
  sha256Hex,
  signSession,
} from "@ngantor/core";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type ClientInfo,
  createApp,
  type HubEnv,
  type LoginLock,
  type OfficePort,
  type TokenInfo,
  type WsChannel,
} from "../src/index";

const ADMIN = "rizz";
const PASSWORD = "correct horse battery";
const SESSION_SECRET = "s".repeat(40);
const HERMES_SECRET = "h".repeat(40);
const ORIGIN = "https://hub.test";

let env: HubEnv;
beforeAll(async () => {
  env = {
    NGANTOR_ADMIN_USER: ADMIN,
    NGANTOR_ADMIN_PASSWORD_HASH: await hashPassword(PASSWORD, { iterations: 1000 }),
    NGANTOR_SESSION_SECRET: SESSION_SECRET,
    NGANTOR_HERMES_SECRET: HERMES_SECRET,
  };
});

function harness(client: ClientInfo = { ip: "203.0.113.5", secure: true, loopback: false }) {
  const calls = {
    ingest: [] as { ev: NgantorEvent; credId: string }[],
    checkLogin: [] as string[],
    loginSucceeded: [] as string[],
    upgrade: [] as WsChannel[],
    hasToken: [] as string[],
    hermesMachine: [] as string[],
  };
  const machines = new Map<string, TokenInfo & { hash: string; secret?: string }>();
  const office: OfficePort = {
    ingest: async (ev, credId) => {
      calls.ingest.push({ ev, credId });
      return "ok";
    },
    checkLogin: async (ip): Promise<LoginLock> => {
      calls.checkLogin.push(ip);
      return { locked: false };
    },
    loginSucceeded: async (ip) => {
      calls.loginSucceeded.push(ip);
    },
    hasToken: async (hash) => {
      calls.hasToken.push(hash);
      return [...machines.values()].some((m) => m.hash === hash);
    },
    listTokens: async () =>
      [...machines.values()].map(({ hash: _hash, secret: _secret, ...info }) => info),
    hermesMachine: async (id) => {
      calls.hermesMachine.push(id);
      const m = machines.get(id);
      return m?.secret ? { name: m.name, secret: m.secret } : null;
    },
    addToken: async (name, hash, secret) => {
      if (name === "taken") return { ok: false, error: "name_taken" };
      if (name === "full") return { ok: false, error: "token_limit" };
      const token = {
        id: hash.slice(0, 12),
        name,
        kind: secret ? ("hermes" as const) : ("claude-code" as const),
        createdAt: "2026-12-15T00:00:00.000Z",
      };
      machines.set(token.id, { ...token, hash, ...(secret ? { secret } : {}) });
      return { ok: true, token };
    },
    revokeToken: async (id) => machines.delete(id),
  };
  const app = createApp<HubEnv>({
    office: () => office,
    upgrade: (_req, channel) => {
      calls.upgrade.push(channel);
      return new Response(null, { status: 200 });
    },
    client: () => client,
  });
  return { app, calls };
}

const login = (username = ADMIN, password = PASSWORD, origin = ORIGIN) => ({
  method: "POST",
  headers: { "content-type": "application/json", origin },
  body: JSON.stringify({ username, password }),
});

describe("createApp", () => {
  it("answers /healthz", async () => {
    const { app } = harness();
    const res = await app.request("/healthz", {}, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("rejects login over plain http from a remote client before reserving a slot", async () => {
    const { app, calls } = harness({ ip: "203.0.113.5", secure: false, loopback: false });
    const res = await app.request(
      "http://hub.test/auth/login",
      login(ADMIN, PASSWORD, "http://hub.test"),
      env,
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "https_required" });
    expect(calls.checkLogin).toEqual([]);
  });

  it("allows plain http login from a loopback client", async () => {
    const { app } = harness({ ip: "127.0.0.1", secure: false, loopback: true });
    const res = await app.request(
      "http://localhost/auth/login",
      login(ADMIN, "wrong password!", "http://localhost"),
      env,
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_credentials" });
  });

  it("sets a Secure cookie only when the client is secure", async () => {
    const secure = harness({ ip: "203.0.113.5", secure: true, loopback: false });
    const a = await secure.app.request(`${ORIGIN}/auth/login`, login(), env);
    expect(a.status).toBe(204);
    expect(a.headers.get("set-cookie")).toContain("Secure");

    const local = harness({ ip: "127.0.0.1", secure: false, loopback: true });
    const b = await local.app.request(
      "http://localhost/auth/login",
      login(ADMIN, PASSWORD, "http://localhost"),
      env,
    );
    expect(b.status).toBe(204);
    expect(b.headers.get("set-cookie")).not.toContain("Secure");
  });

  // Behind a TLS proxy the runtime sees an http:// URL, but the browser's Origin is https.
  it("checks Origin against https when the client is secure, even on an http request URL", async () => {
    const proxied = harness({ ip: "203.0.113.5", secure: true, loopback: false });
    const logout = (origin: string) => ({ method: "POST", headers: { origin } });

    const ok = await proxied.app.request("http://hub.test/auth/login", login(), env);
    expect(ok.status).toBe(204);
    expect(ok.headers.get("set-cookie")).toContain("Secure");
    const out = await proxied.app.request("http://hub.test/auth/logout", logout(ORIGIN), env);
    expect(out.status).toBe(204);

    for (const origin of ["http://hub.test", "https://evil.test"]) {
      const bad = await proxied.app.request(
        "http://hub.test/auth/login",
        login(ADMIN, PASSWORD, origin),
        env,
      );
      expect(bad.status).toBe(403);
      expect(await bad.json()).toEqual({ error: "bad_origin" });
      const badOut = await proxied.app.request("http://hub.test/auth/logout", logout(origin), env);
      expect(badOut.status).toBe(403);
      expect(await badOut.json()).toEqual({ error: "bad_origin" });
    }
  });

  it("locks out by client ip, or by 'unknown' when the ip is missing", async () => {
    const known = harness({ ip: "203.0.113.9", secure: true, loopback: false });
    await known.app.request(`${ORIGIN}/auth/login`, login(), env);
    expect(known.calls.checkLogin).toEqual(["203.0.113.9"]);
    expect(known.calls.loginSucceeded).toEqual(["203.0.113.9"]);

    const unknown = harness({ ip: null, secure: true, loopback: false });
    await unknown.app.request(`${ORIGIN}/auth/login`, login(), env);
    expect(unknown.calls.checkLogin).toEqual(["unknown"]);
  });

  describe("hermes", () => {
    const body = JSON.stringify({
      hook_event_name: "pre_tool_call",
      profile: "default",
      tool_name: "terminal",
      tool_input: { command: "ls" },
      session_id: "s1",
      extra: {},
      timestamp: new Date().toISOString(),
    });
    const init = () => ({
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hermes-signature-256": `sha256=${createHmac("sha256", HERMES_SECRET).update(body).digest("hex")}`,
      },
      body,
    });
    const idOf = async (input: string) => `hermes:${(await sha256Hex(input)).slice(0, 12)}`;

    it("scopes the agent by a keyed hash of the client ip", async () => {
      const ip = "198.51.100.23";
      const { app, calls } = harness({ ip, secure: true, loopback: false });
      const res = await app.request(`${ORIGIN}/ingest/hermes`, init(), env);
      expect(res.status).toBe(202);
      const key = await hermesIpKey(ip, HERMES_SECRET);
      expect(calls.ingest[0]?.ev.agentId).toBe(await idOf(`i:${key}/default`));
      expect(calls.ingest[0]?.credId).toBe("hermes");
    });

    it("uses no origin when the client ip is unknown", async () => {
      const { app, calls } = harness({ ip: null, secure: true, loopback: false });
      const res = await app.request(`${ORIGIN}/ingest/hermes`, init(), env);
      expect(res.status).toBe(202);
      expect(calls.ingest[0]?.ev.agentId).toBe(await idOf("default"));
    });
  });

  describe("/ws", () => {
    const ws = (headers: Record<string, string> = {}) => ({
      headers: { upgrade: "websocket", ...headers },
    });

    it("upgrades into the public channel without a session", async () => {
      const { app, calls } = harness();
      const res = await app.request(`${ORIGIN}/ws`, ws(), env);
      expect(res.status).toBe(200);
      expect(calls.upgrade).toEqual([{ kind: "public" }]);
    });

    it("upgrades into the detail channel with a valid session cookie", async () => {
      const { app, calls } = harness();
      const now = Date.now();
      const token = await signSession(ADMIN, SESSION_SECRET, now);
      const res = await app.request(
        `${ORIGIN}/ws`,
        ws({ cookie: `${SESSION_COOKIE}=${token}` }),
        env,
      );
      expect(res.status).toBe(200);
      expect(calls.upgrade).toHaveLength(1);
      const channel = calls.upgrade[0];
      expect(channel?.kind).toBe("detail");
      expect(channel?.kind === "detail" && channel.exp > now).toBe(true);
    });

    it("refuses a request without an upgrade header", async () => {
      const { app, calls } = harness();
      const res = await app.request(`${ORIGIN}/ws`, {}, env);
      expect(res.status).toBe(426);
      expect(calls.upgrade).toEqual([]);
    });
  });
});

describe("machine tokens", () => {
  const cookie = async (now = Date.now()) =>
    `${SESSION_COOKIE}=${await signSession(ADMIN, SESSION_SECRET, now)}`;
  const post = async (body: unknown, headers: Record<string, string> = {}) => ({
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      cookie: await cookie(),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const TOKENS = `${ORIGIN}/auth/tokens`;
  const REVOKE = `${ORIGIN}/auth/tokens/revoke`;
  const send = (token: string) => ({
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      v: 1,
      source: "claude-code",
      agentId: "a1",
      kind: "session.start",
      label: { name: "Claude" },
      ts: new Date().toISOString(),
    }),
  });

  it("creates a token that ingests until it is revoked", async () => {
    const { app, calls } = harness();
    const created = await app.request(TOKENS, await post({ name: "  laptop  " }), env);
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const body = (await created.json()) as { id: string; name: string; token: string };
    expect(body.name).toBe("laptop");
    expect(body.token).toMatch(/^ngt_live_[A-Za-z0-9_-]{43}$/);
    expect(body.id).toBe((await sha256Hex(body.token)).slice(0, 12));

    const listed = await app.request(TOKENS, { headers: { cookie: await cookie() } }, env);
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toBe("no-store");
    const text = await listed.text();
    expect(JSON.parse(text)).toEqual({
      tokens: [
        {
          id: body.id,
          name: "laptop",
          kind: "claude-code",
          createdAt: "2026-12-15T00:00:00.000Z",
        },
      ],
      envTokens: 0,
    });
    expect(text).not.toContain(await sha256Hex(body.token));

    const ok = await app.request(`${ORIGIN}/ingest/claude-code`, send(body.token), env);
    expect(ok.status).toBe(202);
    expect(calls.ingest[0]?.credId).toBe(body.id);

    expect((await app.request(REVOKE, await post({ id: body.id }), env)).status).toBe(204);
    const gone = await app.request(`${ORIGIN}/ingest/claude-code`, send(body.token), env);
    expect(gone.status).toBe(401);
    const again = await app.request(REVOKE, await post({ id: body.id }), env);
    expect(again.status).toBe(404);
    expect(await again.json()).toEqual({ error: "not_found" });
  });

  it("asks the office only about well-formed tokens that the env list does not know", async () => {
    const { app, calls } = harness();
    const token = `ngt_live_${"A".repeat(43)}`;
    const withEnv = { ...env, NGANTOR_TOKEN_HASHES: await sha256Hex(token) };
    expect((await app.request(`${ORIGIN}/ingest/claude-code`, send(token), withEnv)).status).toBe(
      202,
    );
    for (const bad of ["x", "ngt_live_short", `ngt_live_${"A".repeat(44)}`]) {
      const res = await app.request(`${ORIGIN}/ingest/claude-code`, send(bad), withEnv);
      expect(res.status).toBe(401);
    }
    expect(calls.hasToken).toEqual([]);
    const other = send(`ngt_live_${"B".repeat(43)}`);
    expect((await app.request(`${ORIGIN}/ingest/generic`, other, withEnv)).status).toBe(401);
    expect(calls.hasToken).toHaveLength(1);
  });

  it("counts env tokens without listing them", async () => {
    const { app } = harness();
    const hashes = [await sha256Hex("a"), await sha256Hex("b")].join(",");
    const res = await app.request(
      TOKENS,
      { headers: { cookie: await cookie() } },
      { ...env, NGANTOR_TOKEN_HASHES: hashes },
    );
    expect(await res.json()).toEqual({ tokens: [], envTokens: 2 });
  });

  it("refuses every route without a valid session", async () => {
    const { app } = harness();
    const expired = await cookie(Date.now() - 8 * 24 * 60 * 60 * 1000);
    for (const value of ["", "ngantor_session=forged", expired]) {
      const list = await app.request(TOKENS, { headers: { cookie: value } }, env);
      const create = await app.request(TOKENS, await post({ name: "x" }, { cookie: value }), env);
      const revoke = await app.request(REVOKE, await post({ id: "x" }, { cookie: value }), env);
      for (const res of [list, create, revoke]) {
        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ error: "unauthorized" });
      }
    }
  });

  it("refuses cross-site posts, plain http and a hub without login", async () => {
    const evil = await post({ name: "x" }, { origin: "https://evil.test" });
    const a = await harness().app.request(TOKENS, evil, env);
    expect([a.status, await a.json()]).toEqual([403, { error: "bad_origin" }]);

    const plain = harness({ ip: "203.0.113.5", secure: false, loopback: false });
    const b = await plain.app.request(TOKENS, await post({ name: "x" }), env);
    expect([b.status, await b.json()]).toEqual([403, { error: "https_required" }]);

    const c = await harness().app.request(TOKENS, await post({ name: "x" }), {});
    expect([c.status, await c.json()]).toEqual([503, { error: "login_disabled" }]);
  });

  it("refuses bad bodies", async () => {
    const { app } = harness();
    const bad = [
      "not json",
      "[]",
      {},
      { name: 7 },
      { name: "   " },
      { name: "a".repeat(41) },
      { name: "a\nb" },
      { name: "a\u202eb" },
      { name: "a\u2028b" },
    ];
    for (const body of bad) {
      const res = await app.request(TOKENS, await post(body), env);
      expect([JSON.stringify(body), res.status]).toEqual([JSON.stringify(body), 400]);
    }
    expect((await app.request(REVOKE, await post({ id: 7 }), env)).status).toBe(400);
    const form = await post({ name: "x" }, { "content-type": "text/plain" });
    expect((await app.request(TOKENS, form, env)).status).toBe(415);
    const big = await post({ name: "x".repeat(2000) });
    expect((await app.request(TOKENS, big, env)).status).toBe(413);
  });

  it("stores one spelling of a name and accepts joined emoji", async () => {
    const { app } = harness();
    const name = async (raw: string) => {
      const res = await app.request(TOKENS, await post({ name: raw }), env);
      return ((await res.json()) as { name?: string }).name;
    };
    expect(await name("cafe\u0301")).toBe("caf\u00e9");
    expect(await name("\u{1F469}\u200D\u{1F4BB} laptop")).toBe("\u{1F469}\u200D\u{1F4BB} laptop");
  });

  it("checks the guards in order when several fail", async () => {
    const plain = { ip: "203.0.113.5", secure: false, loopback: false };
    const evil = { origin: "https://evil.test", cookie: "", "content-type": "text/plain" };
    const code = async (
      h: ReturnType<typeof harness>,
      headers: Record<string, string>,
      e: HubEnv,
    ) => (await (await h.app.request(TOKENS, await post("nope", headers), e)).json()) as unknown;
    expect(await code(harness(plain), evil, {})).toEqual({ error: "login_disabled" });
    expect(await code(harness(plain), evil, env)).toEqual({ error: "https_required" });
    expect(await code(harness(), evil, env)).toEqual({ error: "bad_origin" });
    const { origin: _origin, ...sameSite } = evil;
    expect(await code(harness(), sameSite, env)).toEqual({ error: "unauthorized" });
  });

  describe("for Hermes", () => {
    const hook = (secret: string, over: Record<string, unknown> = {}) => {
      const body = JSON.stringify({
        hook_event_name: "pre_llm_call",
        timestamp: new Date().toISOString(),
        profile: "default",
        cwd: "/srv/ngantor",
        ...over,
      });
      const mac = createHmac("sha256", secret).update(body).digest("hex");
      return { method: "POST", headers: { "x-hermes-signature-256": `sha256=${mac}` }, body };
    };
    const create = async (app: ReturnType<typeof harness>["app"], name = "srv1") => {
      const res = await app.request(TOKENS, await post({ name, kind: "hermes" }), env);
      expect(res.status).toBe(201);
      return (await res.json()) as { id: string; token: string; kind: string };
    };
    const url = (query: string) => `${ORIGIN}/ingest/hermes?${query}`;

    it("creates a secret that signs events until it is revoked, even without the shared one", async () => {
      const { app, calls } = harness();
      const { id, token, kind } = await create(app);
      expect(kind).toBe("hermes");
      expect(token).toMatch(/^ngt_hermes_[A-Za-z0-9_-]{43}$/);
      const { NGANTOR_HERMES_SECRET: _shared, ...noShared } = env;

      // The registered name wins over ?host=, so a machine cannot pose as another.
      const ok = await app.request(url(`machine=${id}&host=other`), hook(token), noShared);
      expect(ok.status).toBe(202);
      expect(calls.ingest[0]?.credId).toBe(id);
      expect(calls.ingest[0]?.ev.label.name).toBe("Hermes · srv1");

      const listed = await app.request(TOKENS, { headers: { cookie: await cookie() } }, env);
      const text = await listed.text();
      expect(text).toContain('"kind":"hermes"');
      expect(text).not.toContain(token);

      await app.request(REVOKE, await post({ id }), env);
      expect((await app.request(url(`machine=${id}`), hook(token), noShared)).status).toBe(401);
    });

    it("never mixes the shared secret, other machines and Claude tokens", async () => {
      const { app, calls } = harness();
      const a = await create(app, "srv1");
      const b = await create(app, "srv2");
      const claude = (await (
        await app.request(TOKENS, await post({ name: "laptop" }), env)
      ).json()) as { id: string; token: string };
      const tries: [string, string][] = [
        [`machine=${a.id}`, b.token],
        [`machine=${a.id}`, HERMES_SECRET],
        [`machine=${claude.id}`, claude.token],
        ["host=srv1", a.token],
      ];
      for (const [query, secret] of tries) {
        expect([query, (await app.request(url(query), hook(secret), env)).status]).toEqual([
          query,
          401,
        ]);
      }
      const bearer = await app.request(`${ORIGIN}/ingest/claude-code`, send(a.token), env);
      expect(bearer.status).toBe(401);
      expect(calls.ingest).toEqual([]);
    });

    it("does not ask the office about malformed ids or unsigned requests", async () => {
      const { app, calls } = harness();
      for (const id of ["", "abc", "A".repeat(12), "a".repeat(13), "../../state"]) {
        const res = await app.request(
          url(`machine=${encodeURIComponent(id)}`),
          hook(HERMES_SECRET),
          env,
        );
        expect([id, res.status]).toEqual([id, 401]);
      }
      const unsigned = await app.request(
        url("machine=abcdefabcdef"),
        { method: "POST", body: "{}" },
        env,
      );
      expect(unsigned.status).toBe(401);
      expect(calls.hermesMachine).toEqual([]);
    });

    it("refuses names Hermes URLs cannot carry and unknown kinds", async () => {
      const { app } = harness();
      for (const body of [
        { name: "Srv 1", kind: "hermes" },
        { name: "a".repeat(25), kind: "hermes" },
        { name: "srv1", kind: "cron" },
        { name: "srv1", kind: 7 },
      ]) {
        expect((await app.request(TOKENS, await post(body), env)).status).toBe(400);
      }
    });
  });

  it("maps office refusals to 409", async () => {
    const { app } = harness();
    for (const [name, error] of [
      ["taken", "name_taken"],
      ["full", "token_limit"],
    ]) {
      const res = await app.request(TOKENS, await post({ name }), env);
      expect([res.status, await res.json()]).toEqual([409, { error }]);
    }
  });
});
