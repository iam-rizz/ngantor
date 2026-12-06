import { describe, expect, it } from "vitest";
import { base64urlDecode, base64urlEncode } from "../src/bytes";
import {
  clearSessionCookie,
  readCookie,
  SESSION_TTL_MS,
  sessionCookie,
  signSession,
  verifySession,
} from "../src/session";

const SECRET = "s".repeat(32);
const NOW = 1_700_000_000_000;
const enc = new TextEncoder();

describe("session", () => {
  it("round-trips user and exp", async () => {
    const token = await signSession("rizz", SECRET, NOW);
    expect(await verifySession(token, SECRET, "rizz", NOW + 1000)).toEqual({
      ok: true,
      user: "rizz",
      exp: NOW + SESSION_TTL_MS,
    });
  });

  it("rejects tampered payload, tampered signature, wrong secret, other user", async () => {
    const token = await signSession("rizz", SECRET, NOW);
    const [p, s] = token.split(".") as [string, string];
    const forged = base64urlEncode(enc.encode(JSON.stringify({ u: "rizz", exp: NOW + 9e12 })));
    expect((await verifySession(`${forged}.${s}`, SECRET, "rizz", NOW)).ok).toBe(false);
    const sig = base64urlDecode(s) as Uint8Array;
    sig[0] = (sig[0] as number) ^ 1;
    expect((await verifySession(`${p}.${base64urlEncode(sig)}`, SECRET, "rizz", NOW)).ok).toBe(
      false,
    );
    expect((await verifySession(token, "t".repeat(32), "rizz", NOW)).ok).toBe(false);
    expect((await verifySession(token, SECRET, "other", NOW)).ok).toBe(false);
  });

  it("rejects at exactly exp", async () => {
    const token = await signSession("rizz", SECRET, NOW);
    expect((await verifySession(token, SECRET, "rizz", NOW + SESSION_TTL_MS - 1)).ok).toBe(true);
    expect((await verifySession(token, SECRET, "rizz", NOW + SESSION_TTL_MS)).ok).toBe(false);
  });

  it("rejects a short secret", async () => {
    const token = await signSession("rizz", "short", NOW);
    expect((await verifySession(token, "short", "rizz", NOW)).ok).toBe(false);
  });

  it("rejects null, empty, a.b.c, non-JSON payload without throwing", async () => {
    for (const t of [null, "", "a.b.c", "!!!.???", "abc", "."]) {
      expect((await verifySession(t, SECRET, "rizz", NOW)).ok).toBe(false);
    }
    // validly signed but non-JSON payload
    const payload = base64urlEncode(enc.encode("not json"));
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
    expect(
      (await verifySession(`${payload}.${base64urlEncode(sig)}`, SECRET, "rizz", NOW)).ok,
    ).toBe(false);
  });

  it("rejects validly signed payloads with bad field types", async () => {
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signed = async (json: string) => {
      const payload = base64urlEncode(enc.encode(json));
      const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
      return `${payload}.${base64urlEncode(sig)}`;
    };
    const future = NOW + 1000;
    const bad = [
      `{"u":"rizz","exp":"${future}"}`,
      `{"u":"rizz","exp":null}`,
      `{"u":"rizz","exp":NaN}`,
      `{"u":"rizz"}`,
      `{"exp":${future}}`,
      `{"u":5,"exp":${future}}`,
      `{"u":null,"exp":${future}}`,
      "null",
      "[]",
    ];
    for (const json of bad) {
      expect((await verifySession(await signed(json), SECRET, "rizz", NOW)).ok, json).toBe(false);
    }
    expect(
      (await verifySession(await signed(`{"u":"rizz","exp":${future}}`), SECRET, "rizz", NOW)).ok,
    ).toBe(true);
  });

  it("cookie attributes", () => {
    expect(sessionCookie("t", true)).toBe(
      "ngantor_session=t; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800; Secure",
    );
    expect(sessionCookie("t", false)).toBe(
      "ngantor_session=t; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800",
    );
    expect(clearSessionCookie(true)).toContain("Max-Age=0");
    expect(clearSessionCookie(true)).toContain("; Secure");
    expect(clearSessionCookie(false)).not.toContain("Secure");
  });

  it("readCookie finds a named cookie", () => {
    expect(readCookie("a=1; ngantor_session=x; b=2", "ngantor_session")).toBe("x");
    expect(readCookie("a=1", "ngantor_session")).toBeNull();
    expect(readCookie(null, "ngantor_session")).toBeNull();
  });
});
