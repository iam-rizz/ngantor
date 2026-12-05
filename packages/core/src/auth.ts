const TOKEN_PREFIX = "ngt_live_";
const TOKEN_BYTES = 32;
const CRED_ID_LENGTH = 12;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const encoder = new TextEncoder();

export async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(s));
  let out = "";
  for (const b of new Uint8Array(digest)) out += b.toString(16).padStart(2, "0");
  return out;
}

// Hand-rolled: core may not use Buffer, and btoa needs a binary-string detour.
function base64url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] as number;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += B64URL[b0 >> 2];
    out += B64URL[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)];
    if (b1 !== undefined) out += B64URL[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)];
    if (b2 !== undefined) out += B64URL[b2 & 63];
  }
  return out;
}

export function generateToken(): string {
  const bytes = new Uint8Array(TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  return TOKEN_PREFIX + base64url(bytes);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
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
