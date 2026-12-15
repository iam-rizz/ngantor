export const MAX_MACHINE_TOKENS = 50;
export const MAX_MACHINE_NAME_CHARS = 40;
export const TOKEN_ID_CHARS = 12;

// What the hub stores per machine. The raw token is shown once and never kept.
export interface MachineToken {
  id: string;
  name: string;
  hash: string;
  createdAt: string;
}

export type TokenInfo = Omit<MachineToken, "hash">;

export type AddTokenResult =
  | { ok: true; token: TokenInfo }
  | { ok: false; error: "name_taken" | "token_limit" };

export const tokenInfo = ({ id, name, createdAt }: MachineToken): TokenInfo => ({
  id,
  name,
  createdAt,
});

// \p{C} covers control, invisible format (bidi overrides) and unpaired surrogate characters.
export function machineName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  if (name === "" || [...name].length > MAX_MACHINE_NAME_CHARS || /\p{C}/u.test(name)) return null;
  return name;
}

export function planAddToken(
  tokens: readonly MachineToken[],
  name: string,
  hash: string,
  now: number,
): { ok: true; token: MachineToken } | { ok: false; error: "name_taken" | "token_limit" } {
  const key = name.toLowerCase();
  if (tokens.some((t) => t.name.toLowerCase() === key)) return { ok: false, error: "name_taken" };
  if (tokens.length >= MAX_MACHINE_TOKENS) return { ok: false, error: "token_limit" };
  const id = hash.slice(0, TOKEN_ID_CHARS);
  return { ok: true, token: { id, name, hash, createdAt: new Date(now).toISOString() } };
}
