export const MAX_MACHINE_TOKENS = 50;
export const MAX_MACHINE_NAME_CHARS = 40;
export const TOKEN_ID_CHARS = 12;

export type TokenKind = "claude-code" | "hermes";

// What the hub stores per machine. A bearer token is kept only as a hash. A Hermes secret has to be
// kept as it is, because checking an HMAC needs the secret itself; its presence marks the kind.
export interface MachineToken {
  id: string;
  name: string;
  hash: string;
  createdAt: string;
  secret?: string;
}

// What leaves the hub: never the hash or the secret.
export interface TokenInfo {
  id: string;
  name: string;
  kind: TokenKind;
  createdAt: string;
}

export interface HermesMachine {
  name: string;
  secret: string;
}

export type AddTokenResult =
  | { ok: true; token: TokenInfo }
  | { ok: false; error: "name_taken" | "token_limit" };

const kindOf = (secret: string | undefined): TokenKind =>
  secret === undefined ? "claude-code" : "hermes";

export const tokenInfo = ({ id, name, createdAt, secret }: MachineToken): TokenInfo => ({
  id,
  name,
  kind: kindOf(secret),
  createdAt,
});

export const isTokenKind = (x: unknown): x is TokenKind => x === "claude-code" || x === "hermes";
export const isTokenId = (s: string): boolean => /^[0-9a-f]{12}$/.test(s);

// Control, line-separator, invisible format (bidi overrides) and unpaired surrogate characters.
// The zero-width joiner is allowed because emoji such as a person at a laptop are built with it.
const FORBIDDEN_IN_NAME = /[\u2028\u2029]|(?!\u200d)\p{C}/u;

export function machineName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.normalize("NFC").trim();
  if (name === "" || [...name].length > MAX_MACHINE_NAME_CHARS || FORBIDDEN_IN_NAME.test(name))
    return null;
  return name;
}

export function planAddToken(
  tokens: readonly MachineToken[],
  name: string,
  hash: string,
  now: number,
  secret?: string,
): { ok: true; token: MachineToken } | { ok: false; error: "name_taken" | "token_limit" } {
  const key = name.toLowerCase();
  if (tokens.some((t) => kindOf(t.secret) === kindOf(secret) && t.name.toLowerCase() === key))
    return { ok: false, error: "name_taken" };
  if (tokens.length >= MAX_MACHINE_TOKENS) return { ok: false, error: "token_limit" };
  const id = hash.slice(0, TOKEN_ID_CHARS);
  const token: MachineToken = { id, name, hash, createdAt: new Date(now).toISOString() };
  if (secret !== undefined) token.secret = secret;
  return { ok: true, token };
}
