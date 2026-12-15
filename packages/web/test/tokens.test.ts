import { describe, expect, it, vi } from "vitest";
import { createToken, listTokens, revokeToken } from "../src/tokens";

const reply = (status: number, body?: unknown) =>
  vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status }));
const TOKEN = {
  id: "abc",
  name: "laptop",
  kind: "claude-code",
  createdAt: "2026-12-15T00:00:00.000Z",
};

describe("tokens api", () => {
  it("lists tokens", async () => {
    const f = reply(200, { tokens: [TOKEN], envTokens: 2 });
    expect(await listTokens(f)).toEqual({ ok: true, tokens: [TOKEN], envTokens: 2 });
    expect(f).toHaveBeenCalledWith("/auth/tokens", expect.objectContaining({ cache: "no-store" }));
  });

  it("creates and revokes with JSON posts", async () => {
    const f = reply(201, { ...TOKEN, token: "ngt_live_x" });
    expect(await createToken("laptop", "claude-code", f)).toEqual({
      ok: true,
      token: "ngt_live_x",
      info: TOKEN,
    });
    expect(f).toHaveBeenCalledWith(
      "/auth/tokens",
      expect.objectContaining({ method: "POST", body: '{"name":"laptop","kind":"claude-code"}' }),
    );
    const r = reply(204);
    expect(await revokeToken("abc", r)).toEqual({ ok: true });
    expect(r).toHaveBeenCalledWith(
      "/auth/tokens/revoke",
      expect.objectContaining({ body: '{"id":"abc"}' }),
    );
  });

  it.each([
    [401, "unauthorized", "unauthorized"],
    [409, "name_taken", "name_taken"],
    [409, "token_limit", "token_limit"],
    [400, "invalid", "invalid"],
    [404, "not_found", "not_found"],
    [500, undefined, "network"],
  ])("maps %s %s to %s", async (status, error, want) => {
    expect(await createToken("x", "hermes", reply(status, { error }))).toEqual({
      ok: false,
      error: want,
    });
  });

  it("reads entries from a hub that does not send a kind yet", async () => {
    const { kind: _kind, ...old } = TOKEN;
    const f = reply(200, { tokens: [old], envTokens: 0 });
    expect(await listTokens(f)).toEqual({ ok: true, tokens: [TOKEN], envTokens: 0 });
  });

  it("treats a broken reply or a lost connection as a network error", async () => {
    const down = vi.fn(async () => Promise.reject(new TypeError("offline")));
    for (const f of [down, reply(200, { nope: 1 }), reply(200)]) {
      expect(await listTokens(f)).toEqual({ ok: false, error: "network" });
    }
  });
});
