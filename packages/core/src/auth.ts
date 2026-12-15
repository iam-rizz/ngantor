import { base64urlEncode, timingSafeEqual } from "./bytes";

const TOKEN_PREFIX = "ngt_live_";
const HERMES_SECRET_PREFIX = "ngt_hermes_";
const TOKEN_BYTES = 32;
const CRED_ID_LENGTH = 12;
const TOKEN_PATTERN = /^ngt_live_[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

const encoder = new TextEncoder();

export async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(s));
  let out = "";
  for (const b of new Uint8Array(digest)) out += b.toString(16).padStart(2, "0");
  return out;
}

const randomText = (): string =>
  base64urlEncode(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)));

export const generateToken = (): string => TOKEN_PREFIX + randomText();

// The HMAC secret of one Hermes machine. Its prefix differs so it can never pass as a bearer token.
export const generateHermesSecret = (): string => HERMES_SECRET_PREFIX + randomText();

// Cheap filter before a storage lookup: anything generateToken cannot have produced is refused.
export const isTokenShape = (s: string): boolean => TOKEN_PATTERN.test(s);

export function bearerToken(header: string | null): string | null {
  return header === null ? null : (/^Bearer (\S+)$/.exec(header)?.[1] ?? null);
}

export async function verifyBearer(
  header: string | null,
  allowedHashes: string[],
): Promise<{ ok: true; credId: string } | { ok: false }> {
  const token = bearerToken(header);
  if (token === null) return { ok: false };
  const hash = await sha256Hex(token);
  // Scan the whole list without early exit so timing does not reveal which entry matched.
  let found = false;
  for (const allowed of allowedHashes) {
    if (timingSafeEqual(hash, allowed)) found = true;
  }
  return found ? { ok: true, credId: hash.slice(0, CRED_ID_LENGTH) } : { ok: false };
}

export function parseHashList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,]+/)
    .map((s) => s.toLowerCase())
    .filter((s) => HASH_PATTERN.test(s));
}
