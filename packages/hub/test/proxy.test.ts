import { describe, expect, it } from "vitest";
import { PROXY_WARNING, parseTrustedProxies, resolveClient } from "../src/proxy";

function proxies(raw: string | undefined) {
  const r = parseTrustedProxies(raw);
  if (!r.ok) throw new Error(`bad ${r.bad}`);
  return r.proxies;
}

const h = (o: Record<string, string> = {}) => new Headers(o);

describe("parseTrustedProxies", () => {
  it.each([
    "",
    undefined,
    "127.0.0.1",
    "10.0.0.0/8, 172.16.0.0/12",
    "::1",
    "fd00::/8",
    "2001:db8::/32",
  ])("accepts %j", (raw) => {
    expect(parseTrustedProxies(raw).ok).toBe(true);
  });

  it.each(["10.0.0.0/33", "300.1.1.1", "abc", "::1/129", "1.2.3.4/"])("rejects %j", (raw) => {
    expect(parseTrustedProxies(raw)).toEqual({ ok: false, bad: raw });
  });

  it("reports the first invalid entry as written", () => {
    expect(parseTrustedProxies("10.0.0.1, nope, 999.0.0.0")).toEqual({ ok: false, bad: "nope" });
  });
});

describe("resolveClient", () => {
  it("ignores forwarded headers from an untrusted peer", () => {
    const r = resolveClient(
      "203.0.113.9",
      h({ "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "https" }),
      proxies(""),
    );
    expect(r).toEqual({ ip: "203.0.113.9", secure: false, loopback: false, untrustedProxy: true });
  });

  it("treats direct loopback as loopback", () => {
    expect(resolveClient("127.0.0.1", h(), proxies(""))).toEqual({
      ip: "127.0.0.1",
      secure: false,
      loopback: true,
      untrustedProxy: false,
    });
  });

  it("drops loopback when an untrusted proxy forwards", () => {
    expect(
      resolveClient("127.0.0.1", h({ "x-forwarded-for": "198.51.100.4" }), proxies("")),
    ).toEqual({
      ip: "127.0.0.1",
      secure: false,
      loopback: false,
      untrustedProxy: true,
    });
  });

  it.each(["x-real-ip", "forwarded", "x-forwarded-proto"])("flags %s as a proxy header", (name) => {
    expect(resolveClient("127.0.0.1", h({ [name]: "x" }), proxies("")).untrustedProxy).toBe(true);
  });

  it("normalizes IPv4-mapped IPv6 peers", () => {
    expect(resolveClient("::ffff:127.0.0.1", h(), proxies(""))).toMatchObject({
      ip: "127.0.0.1",
      loopback: true,
    });
  });

  it("walks XFF right to left and reads the last proto", () => {
    expect(
      resolveClient(
        "172.18.0.5",
        h({ "x-forwarded-for": "198.51.100.4, 172.18.0.9", "x-forwarded-proto": "http, HTTPS" }),
        proxies("172.18.0.0/16"),
      ),
    ).toEqual({ ip: "198.51.100.4", secure: true, loopback: false, untrustedProxy: false });
  });

  it("picks the rightmost untrusted XFF entry", () => {
    const r = resolveClient(
      "172.18.0.5",
      h({ "x-forwarded-for": "203.0.113.1, 198.51.100.4" }),
      proxies("172.18.0.0/16"),
    );
    expect(r.ip).toBe("198.51.100.4");
  });

  it("falls back to the leftmost entry when all are trusted", () => {
    expect(
      resolveClient("172.18.0.5", h({ "x-forwarded-for": "172.18.0.2" }), proxies("172.18.0.0/16"))
        .ip,
    ).toBe("172.18.0.2");
    expect(
      resolveClient(
        "172.18.0.5",
        h({ "x-forwarded-for": "172.18.0.2, 172.18.0.3" }),
        proxies("172.18.0.0/16"),
      ).ip,
    ).toBe("172.18.0.2");
  });

  it("falls back to the peer for empty or invalid XFF", () => {
    const p = proxies("172.18.0.0/16");
    expect(resolveClient("172.18.0.5", h({ "x-forwarded-for": "" }), p).ip).toBe("172.18.0.5");
    expect(resolveClient("172.18.0.5", h(), p).ip).toBe("172.18.0.5");
    expect(resolveClient("172.18.0.5", h({ "x-forwarded-for": "not-an-ip" }), p).ip).toBe(
      "172.18.0.5",
    );
    expect(
      resolveClient("172.18.0.5", h({ "x-forwarded-for": "198.51.100.4, not-an-ip" }), p).ip,
    ).toBe("172.18.0.5");
  });

  it("is secure=false without a proto header from a trusted proxy", () => {
    expect(resolveClient("172.18.0.5", h(), proxies("172.18.0.0/16")).secure).toBe(false);
  });

  it("handles IPv6 trusted proxies", () => {
    expect(
      resolveClient(
        "::1",
        h({ "x-forwarded-for": "::1", "x-forwarded-proto": "https" }),
        proxies("::1"),
      ),
    ).toEqual({ ip: "::1", secure: true, loopback: true, untrustedProxy: false });
  });

  it("matches IPv6 CIDR ranges", () => {
    const p = proxies("fd00::/8");
    expect(resolveClient("fd12::1", h({ "x-forwarded-for": "2001:db8::7" }), p).ip).toBe(
      "2001:db8::7",
    );
  });

  // One client must have one login lock and one Hermes key, however its address is written.
  it.each([
    ["2001:0DB8:0:0:0:0:0:1", "2001:db8::1"],
    ["2001:db8::1", "2001:db8::1"],
    ["2001:db8:0:1:1:1:1:1", "2001:db8:0:1:1:1:1:1"],
    ["2001:0:0:1:0:0:0:1", "2001:0:0:1::1"],
    ["2001:db8:0:0:1:0:0:1", "2001:db8::1:0:0:1"],
    ["0:0:0:0:0:0:0:1", "::1"],
    ["fe80:0:0:0:0:0:0:0", "fe80::"],
  ])("canonicalizes IPv6 %s to %s", (raw, want) => {
    expect(resolveClient(raw, h(), proxies("")).ip).toBe(want);
    const viaProxy = resolveClient("10.0.0.1", h({ "x-forwarded-for": raw }), proxies("10.0.0.1"));
    expect(viaProxy.ip).toBe(want);
  });

  it("returns a null ip for a missing peer", () => {
    expect(resolveClient(null, h(), proxies(""))).toMatchObject({ ip: null, loopback: false });
  });
});

describe("PROXY_WARNING", () => {
  it("names the peer", () => {
    expect(PROXY_WARNING("10.0.0.1")).toBe(
      "warning: request from 10.0.0.1 carries proxy headers but the peer is not in NGANTOR_TRUSTED_PROXIES; treating it as remote. Set NGANTOR_TRUSTED_PROXIES to your proxy's address.",
    );
  });
});
