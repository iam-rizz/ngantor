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
  };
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
