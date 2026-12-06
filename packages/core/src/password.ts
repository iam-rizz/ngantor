import { base64urlDecode, base64urlEncode, timingSafeEqualBytes } from "./bytes";

// Measured on the Workers free tier, see docs/notes/pbkdf2-workers.md.
export const PBKDF2_ITERATIONS = 20_000;
// workerd rejects PBKDF2 above this count.
export const PBKDF2_MAX_ITERATIONS = 100_000;
// /auth/login rejects longer usernames or passwords; login-secrets enforces the same cap.
export const MAX_CREDENTIAL_CHARS = 256;

const ALGORITHM = "pbkdf2-sha256";
const SALT_BYTES = 16;
const HASH_BYTES = 32;

const encoder = new TextEncoder();

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new Uint8Array(salt), iterations },
    key,
    HASH_BYTES * 8,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(
  password: string,
  opts: { iterations?: number; salt?: Uint8Array } = {},
): Promise<string> {
  const iterations = opts.iterations ?? PBKDF2_ITERATIONS;
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await derive(password, salt, iterations);
  return `${ALGORITHM}$${iterations}$${base64urlEncode(salt)}$${base64urlEncode(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const parts = stored.split("$");
    if (parts.length !== 4 || parts[0] !== ALGORITHM) return false;
    const [, iterText, saltText, hashText] = parts as [string, string, string, string];
    if (!/^\d+$/.test(iterText)) return false;
    const iterations = Number(iterText);
    if (iterations < 1 || iterations > PBKDF2_MAX_ITERATIONS) return false;
    const salt = base64urlDecode(saltText);
    const expected = base64urlDecode(hashText);
    if (salt === null || expected === null || salt.length === 0 || expected.length !== HASH_BYTES)
      return false;
    return timingSafeEqualBytes(await derive(password, salt, iterations), expected);
  } catch {
    return false;
  }
}
