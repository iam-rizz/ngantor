import { describe, expect, it } from "vitest";
import { login, logout } from "../src/auth";

const stub = (res: Response | Error) =>
  (async () => {
    if (res instanceof Error) throw res;
    return res;
  }) as unknown as typeof fetch;

describe("login", () => {
  it("maps 403 https_required, other 403 stays network", async () => {
    expect(
      await login("u", "p", stub(new Response('{"error":"https_required"}', { status: 403 }))),
    ).toEqual({ ok: false, error: "https_required" });
    expect(
      await login("u", "p", stub(new Response('{"error":"bad_origin"}', { status: 403 }))),
    ).toEqual({ ok: false, error: "network" });
    expect(await login("u", "p", stub(new Response("nope", { status: 403 })))).toEqual({
      ok: false,
      error: "network",
    });
  });

  it("maps 204, 401, 429 with Retry-After, 503 and a network error", async () => {
    expect(await login("u", "p", stub(new Response(null, { status: 204 })))).toEqual({ ok: true });
    expect(await login("u", "p", stub(new Response("{}", { status: 401 })))).toEqual({
      ok: false,
      error: "bad_credentials",
    });
    expect(
      await login(
        "u",
        "p",
        stub(new Response("{}", { status: 429, headers: { "retry-after": "42" } })),
      ),
    ).toEqual({ ok: false, error: "locked", retryAfterS: 42 });
    expect(await login("u", "p", stub(new Response("{}", { status: 429 })))).toEqual({
      ok: false,
      error: "locked",
    });
    expect(await login("u", "p", stub(new Response("{}", { status: 503 })))).toEqual({
      ok: false,
      error: "login_disabled",
    });
    expect(await login("u", "p", stub(new Response("{}", { status: 413 })))).toEqual({
      ok: false,
      error: "network",
    });
    expect(await login("u", "p", stub(new TypeError("offline")))).toEqual({
      ok: false,
      error: "network",
    });
  });

  it("posts JSON with same-origin credentials", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const f = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    await login("alice", "pw", f);
    expect(seen?.url).toBe("/auth/login");
    expect(seen?.init.method).toBe("POST");
    expect(seen?.init.credentials).toBe("same-origin");
    expect(new Headers(seen?.init.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(seen?.init.body))).toEqual({ username: "alice", password: "pw" });
  });
});

describe("logout", () => {
  it("logout reports success and failure", async () => {
    expect(await logout(stub(new Response(null, { status: 204 })))).toBe(true);
    expect(await logout(stub(new Response("x", { status: 500 })))).toBe(false);
    expect(await logout(stub(new TypeError("offline")))).toBe(false);
  });
});
