import { evictDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const HUB = "https://hub.test";

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  exports.default.fetch(`${HUB}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "CF-Connecting-IP": "198.51.100.77",
      ...headers,
    },
    body: JSON.stringify(body),
  });

const event = () => ({
  v: 1,
  source: "claude-code",
  agentId: "tok1",
  parentId: null,
  kind: "session.start",
  label: { name: "Claude", project: "ngantor" },
  ts: new Date().toISOString(),
});

describe("machine tokens on the Durable Object", () => {
  it("creates, survives eviction, ingests and stops after revoking", async () => {
    const login = await post("/auth/login", {
      username: env.TEST_ADMIN_USER,
      password: env.TEST_ADMIN_PASSWORD,
    });
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const created = await post("/auth/tokens", { name: "laptop" }, { cookie });
    expect(created.status).toBe(201);
    const { id, token } = (await created.json()) as { id: string; token: string };
    const authorization = `Bearer ${token}`;

    await evictDurableObject(env.OFFICE.get(env.OFFICE.idFromName("default")));

    expect((await post("/ingest/claude-code", event(), { authorization })).status).toBe(202);
    const list = await exports.default.fetch(`${HUB}/auth/tokens`, { headers: { cookie } });
    expect(await list.json()).toMatchObject({ tokens: [{ id, name: "laptop" }], envTokens: 2 });
    expect((await post("/auth/tokens", { name: "LAPTOP" }, { cookie })).status).toBe(409);

    expect((await post("/auth/tokens/revoke", { id }, { cookie })).status).toBe(204);
    expect((await post("/ingest/claude-code", event(), { authorization })).status).toBe(401);
  });

  it("keeps a Hermes secret across eviction and stops after revoking", async () => {
    const login = await post("/auth/login", {
      username: env.TEST_ADMIN_USER,
      password: env.TEST_ADMIN_PASSWORD,
    });
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const created = await post("/auth/tokens", { name: "srv1", kind: "hermes" }, { cookie });
    expect(created.status).toBe(201);
    const { id, token } = (await created.json()) as { id: string; token: string };
    await evictDurableObject(env.OFFICE.get(env.OFFICE.idFromName("default")));

    const deliver = async () => {
      const payload = {
        hook_event_name: "pre_llm_call",
        timestamp: new Date().toISOString(),
        profile: "default",
        cwd: "/srv/app",
      };
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(token),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes))];
      const hex = mac.map((b) => b.toString(16).padStart(2, "0")).join("");
      const headers = { "x-hermes-signature-256": `sha256=${hex}` };
      return (await post(`/ingest/hermes?machine=${id}`, payload, headers)).status;
    };
    expect(await deliver()).toBe(202);
    expect((await post("/auth/tokens/revoke", { id }, { cookie })).status).toBe(204);
    expect(await deliver()).toBe(401);
  });

  it("is closed to the public", async () => {
    expect((await exports.default.fetch(`${HUB}/auth/tokens`)).status).toBe(401);
    expect((await post("/auth/tokens", { name: "x" })).status).toBe(401);
  });
});
