import { describe, expect, it } from "vitest";
import { hashPassword, PBKDF2_ITERATIONS, verifyPassword } from "../src/password";

const FAST = { iterations: 1000 };

describe("password", () => {
  it("hash has the documented format", async () => {
    const h = await hashPassword("secret-password");
    expect(h).toMatch(/^pbkdf2-sha256\$\d+\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(h.split("$")[1]).toBe(String(PBKDF2_ITERATIONS));
  });

  it("verifies the right password and rejects a wrong one", async () => {
    const h = await hashPassword("secret-password", FAST);
    expect(await verifyPassword("secret-password", h)).toBe(true);
    expect(await verifyPassword("other-password", h)).toBe(false);
  });

  it("same password and salt give the same hash; different salt differs", async () => {
    const salt = new Uint8Array(16).fill(7);
    const a = await hashPassword("pw", { ...FAST, salt });
    const b = await hashPassword("pw", { ...FAST, salt });
    const c = await hashPassword("pw", { ...FAST, salt: new Uint8Array(16).fill(8) });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("uses the iteration count stored in the hash", async () => {
    const h = await hashPassword("pw", { iterations: 1000 });
    expect(PBKDF2_ITERATIONS).not.toBe(1000);
    expect(await verifyPassword("pw", h)).toBe(true);
  });

  it("rejects malformed or out-of-range hashes", async () => {
    const good = await hashPassword("pw", FAST);
    const [, , salt, hash] = good.split("$") as [string, string, string, string];
    const bad = [
      "",
      `pbkdf2-sha256$0$${salt}$${hash}`,
      `pbkdf2-sha256$100001$${salt}$${hash}`,
      `pbkdf2-sha256$1.5$${salt}$${hash}`,
      `pbkdf2-sha1$1000$${salt}$${hash}`,
      `pbkdf2-sha256$1000$${salt}`,
      `pbkdf2-sha256$1000$${salt}$${hash}$extra`,
      `pbkdf2-sha256$1000$${"+".repeat(22)}$${hash}`,
      `pbkdf2-sha256$1000$${salt}$${"!".repeat(43)}`,
    ];
    for (const s of bad) expect(await verifyPassword("pw", s)).toBe(false);
  });

  it("handles unicode passwords", async () => {
    const h = await hashPassword("kopi☕", FAST);
    expect(await verifyPassword("kopi☕", h)).toBe(true);
    expect(await verifyPassword("kopi", h)).toBe(false);
  });
});
