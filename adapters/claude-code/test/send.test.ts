import { afterEach, describe, expect, it, vi } from "vitest";
import { send } from "../src/send";

const cfg = { url: "http://hub.invalid", token: "t", detail: "basic" as const };
const ev = {
  v: 1,
  source: "claude-code",
  agentId: "a",
  parentId: null,
  kind: "activity",
  label: { name: "Claude" },
  ts: "2026-12-05T00:00:00Z",
} as const;

afterEach(() => vi.unstubAllGlobals());

const hubReplies = (status: number, body: string) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () => new Response(body, { status, headers: { "content-type": "application/json" } }),
    ),
  );

describe("send error handling", () => {
  it("keeps well-formed hub error codes", async () => {
    hubReplies(429, '{"error":"rate_limited"}');
    expect(await send(cfg, ev)).toEqual({ status: 429, error: "rate_limited" });
  });

  it.each([
    ["newline injection", '{"error":"x\\n2026-01-01T00:00:00Z unauthorized forged"}'],
    ["too long", `{"error":"${"a".repeat(33)}"}`],
    ["uppercase", '{"error":"Bad_Code"}'],
    ["empty", '{"error":""}'],
  ])("drops malformed hub error code: %s", async (_n, body) => {
    hubReplies(500, body);
    expect(await send(cfg, ev)).toEqual({ status: 500, error: undefined });
  });

  it("strips control characters and caps network error messages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error(`boom\n2026-01-01 forged\u0000${"x".repeat(500)}`);
      }),
    );
    const r = await send(cfg, ev);
    expect(r.status).toBe("network");
    expect(r.error).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(r.error?.length).toBeLessThanOrEqual(200);
    expect(r.error).toContain("boom");
  });
});
