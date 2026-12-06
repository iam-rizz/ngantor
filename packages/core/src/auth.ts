import { base64urlEncode, timingSafeEqual } from "./bytes";

const TOKEN_PREFIX = "ngt_live_";
const TOKEN_BYTES = 32;
const CRED_ID_LENGTH = 12;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

const encoder = new TextEncoder();

export async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(s));
  let out = "";
  for (const b of new Uint8Array(digest)) out += b.toString(16).padStart(2, "0");
  return out;
}

export function generateToken(): string {
  const bytes = new Uint8Array(TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  return TOKEN_PREFIX + base64urlEncode(bytes);
}

export async function verifyBearer(
  header: string | null,
  allowedHashes: string[],
): Promise<{ ok: true; credId: string } | { ok: false }> {
  if (header === null) return { ok: false };
  const match = /^Bearer (\S+)$/.exec(header);
  if (!match) return { ok: false };
  const hash = await sha256Hex(match[1] as string);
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
