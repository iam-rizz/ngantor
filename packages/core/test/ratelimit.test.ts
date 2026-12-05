import { describe, expect, it } from "vitest";
import { RateLimiter } from "../src/ratelimit";

describe("RateLimiter", () => {
  it("allows 20 per second per key", () => {
    let t = 1000;
    const rl = new RateLimiter({ perSecond: 20, now: () => t });
    for (let i = 0; i < 20; i++) expect(rl.allow("a")).toBe(true);
    expect(rl.allow("a")).toBe(false);
    expect(rl.allow("b")).toBe(true);
    t += 1000;
    expect(rl.allow("a")).toBe(true);
  });
});
