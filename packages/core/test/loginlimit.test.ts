import { describe, expect, it } from "vitest";
import {
  clearLoginFailures,
  LOGIN_TRACKED_IPS,
  LOGIN_WINDOW_MS,
  type LoginFailures,
  loginLocked,
  recordLoginFailure,
} from "../src/loginlimit";

function fail(f: LoginFailures, ip: string, times: number[]): LoginFailures {
  let out = f;
  for (const t of times) out = recordLoginFailure(out, ip, t);
  return out;
}

describe("login limiter", () => {
  it("fifth failure locks, fourth does not", () => {
    const t = 1_000_000;
    const four = fail({}, "1.1.1.1", [t, t + 1, t + 2, t + 3]);
    expect(loginLocked(four, "1.1.1.1", t + 4)).toEqual({ locked: false });
    const five = recordLoginFailure(four, "1.1.1.1", t + 4);
    expect(loginLocked(five, "1.1.1.1", t + 5).locked).toBe(true);
  });

  it("retryAfterMs counts down from the oldest failure in the window", () => {
    const t = 1_000_000;
    const f = fail({}, "ip", [t, t + 10, t + 20, t + 30, t + 40]);
    expect(loginLocked(f, "ip", t + 100)).toEqual({
      locked: true,
      retryAfterMs: LOGIN_WINDOW_MS - 100,
    });
  });

  it("unlocks after 15 minutes", () => {
    const t = 1_000_000;
    const f = fail({}, "ip", [t, t, t, t, t]);
    expect(loginLocked(f, "ip", t + LOGIN_WINDOW_MS - 1).locked).toBe(true);
    expect(loginLocked(f, "ip", t + LOGIN_WINDOW_MS)).toEqual({ locked: false });
  });

  it("other IPs are unaffected", () => {
    const f = fail(
      {},
      "a",
      [1, 2, 3, 4, 5].map((n) => 1_000_000 + n),
    );
    expect(loginLocked(f, "b", 1_000_010)).toEqual({ locked: false });
  });

  it("clear resets one IP", () => {
    let f = fail({}, "a", [1, 2, 3, 4, 5]);
    f = fail(f, "b", [1]);
    const c = clearLoginFailures(f, "a");
    expect(c.a).toBeUndefined();
    expect(c.b).toEqual([1]);
    expect(f.a).toHaveLength(5);
  });

  it("prunes expired entries of all IPs", () => {
    let f = fail({}, "old", [1000]);
    f = recordLoginFailure(f, "new", 1000 + LOGIN_WINDOW_MS);
    expect(f.old).toBeUndefined();
    expect(f.new).toEqual([1000 + LOGIN_WINDOW_MS]);
  });

  it("keeps at most 1000 IPs", () => {
    let f: LoginFailures = {};
    for (let i = 0; i < LOGIN_TRACKED_IPS + 5; i++)
      f = recordLoginFailure(f, `ip${i}`, 1_000_000 + i);
    expect(Object.keys(f)).toHaveLength(LOGIN_TRACKED_IPS);
    expect(f.ip0).toBeUndefined();
    expect(f[`ip${LOGIN_TRACKED_IPS + 4}`]).toBeDefined();
  });

  it("handles prototype-like IP keys without throwing", () => {
    for (const ip of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(loginLocked({}, ip, 1_000_000)).toEqual({ locked: false });
      let f = recordLoginFailure({}, "other", 1_000_000);
      for (let i = 0; i < 5; i++) f = recordLoginFailure(f, ip, 1_000_000 + i);
      expect(loginLocked(f, ip, 1_000_010).locked).toBe(true);
      expect(loginLocked(f, "other", 1_000_010)).toEqual({ locked: false });
      expect(Object.keys(JSON.parse(JSON.stringify(f)))).toContain(ip);
      expect(loginLocked(clearLoginFailures(f, ip), ip, 1_000_010)).toEqual({ locked: false });
    }
    expect(loginLocked(JSON.parse('{"__proto__":[1]}'), "constructor", 5)).toEqual({
      locked: false,
    });
  });

  it("stores at most 5 failures per IP and stays locked", () => {
    const t = 1_000_000;
    const f = fail(
      {},
      "ip",
      Array.from({ length: 50 }, (_, i) => t + i),
    );
    expect(f.ip).toHaveLength(5);
    expect(f.ip).toEqual([t + 45, t + 46, t + 47, t + 48, t + 49]);
    expect(loginLocked(f, "ip", t + 100).locked).toBe(true);
  });
});
