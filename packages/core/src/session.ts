import { base64urlDecode, base64urlEncode, timingSafeEqual } from "./bytes";

export const SESSION_COOKIE = "ngantor_session";
export const SESSION_TTL_MS = 604_800_000;
export const MIN_SESSION_SECRET_CHARS = 32;

export type SessionResult = { ok: true; user: string; exp: number } | { ok: false };

const FAIL: SessionResult = { ok: false };

function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

export async function signSession(user: string, secret: string, now: number): Promise<string> {
  const enc = new TextEncoder();
  const payload = base64urlEncode(
    enc.encode(JSON.stringify({ u: user, exp: now + SESSION_TTL_MS })),
  );
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), enc.encode(payload));
  return `${payload}.${base64urlEncode(new Uint8Array(sig))}`;
}

// Never throws: any malformed input is simply an invalid session.
export async function verifySession(
  token: string | null,
  secret: string,
  expectedUser: string,
  now: number,
): Promise<SessionResult> {
  try {
    if (!token || secret.length < MIN_SESSION_SECRET_CHARS) return FAIL;
    const parts = token.split(".");
    if (parts.length !== 2) return FAIL;
    const [payload, sig] = parts as [string, string];
    const sigBytes = base64urlDecode(sig);
    if (!sigBytes) return FAIL;
    const enc = new TextEncoder();
    // subtle.verify compares the MAC in constant time.
    const valid = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret, "verify"),
      new Uint8Array(sigBytes),
      enc.encode(payload),
    );
    if (!valid) return FAIL;
    const raw = base64urlDecode(payload);
    if (!raw) return FAIL;
    const data: unknown = JSON.parse(new TextDecoder().decode(raw));
    if (typeof data !== "object" || data === null) return FAIL;
    const { u, exp } = data as { u?: unknown; exp?: unknown };
    if (typeof u !== "string" || typeof exp !== "number" || !Number.isFinite(exp)) return FAIL;
    if (!timingSafeEqual(u, expectedUser)) return FAIL;
    if (now >= exp) return FAIL;
    return { ok: true, user: u, exp };
  } catch {
    return FAIL;
  }
}

export function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? "; Secure" : ""}`;
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}
