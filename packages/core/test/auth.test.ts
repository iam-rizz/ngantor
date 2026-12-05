import { describe, expect, it } from "vitest";
import { generateToken, parseHashList, sha256Hex, verifyBearer } from "../src/auth";

describe("auth", () => {
  it("generateToken has prefix and length", () => {
    const a = generateToken();
    expect(a).toMatch(/^ngt_live_[A-Za-z0-9_-]{43}$/);
    expect(generateToken()).not.toBe(a);
  });

  it("sha256Hex matches known vector", async () => {
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("verifyBearer accepts listed token", async () => {
    const t = generateToken();
    const h = await sha256Hex(t);
    const r = await verifyBearer(`Bearer ${t}`, ["0".repeat(64), h]);
    expect(r).toEqual({ ok: true, credId: h.slice(0, 12) });
  });

  it("verifyBearer rejects unlisted token", async () => {
    const r = await verifyBearer(`Bearer ${generateToken()}`, [await sha256Hex("other")]);
    expect(r).toEqual({ ok: false });
  });

  it("verifyBearer rejects missing or non-Bearer header", async () => {
    const t = generateToken();
    const list = [await sha256Hex(t)];
    expect(await verifyBearer(null, list)).toEqual({ ok: false });
    expect(await verifyBearer(t, list)).toEqual({ ok: false });
    expect(await verifyBearer(`Basic ${t}`, list)).toEqual({ ok: false });
    expect(await verifyBearer("Bearer ", list)).toEqual({ ok: false });
  });

  it("verifyBearer rejects after hash removed from list", async () => {
    const t = generateToken();
    const h = await sha256Hex(t);
    expect((await verifyBearer(`Bearer ${t}`, [h])).ok).toBe(true);
    expect((await verifyBearer(`Bearer ${t}`, [])).ok).toBe(false);
  });

  it("parseHashList ignores junk entries", () => {
    const good = "a".repeat(64);
    const upper = "B".repeat(64);
    expect(parseHashList(undefined)).toEqual([]);
    expect(parseHashList(`${good}, ${upper}\n junk ${"c".repeat(63)} ${"g".repeat(64)}`)).toEqual([
      good,
      "b".repeat(64),
    ]);
  });
});
