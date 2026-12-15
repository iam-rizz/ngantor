export interface TokenInfo {
  id: string;
  name: string;
  createdAt: string;
}

const KNOWN_ERRORS = ["unauthorized", "name_taken", "token_limit", "invalid", "not_found"] as const;
export type TokenError = (typeof KNOWN_ERRORS)[number] | "network";
type Failed = { ok: false; error: TokenError };

const URL_TOKENS = "/auth/tokens";

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
const isInfo = (x: unknown): x is TokenInfo =>
  isObject(x) && ["id", "name", "createdAt"].every((k) => typeof x[k] === "string");
const failed = (error: TokenError): Failed => ({ ok: false, error });

async function call(
  fetchImpl: typeof fetch,
  url: string,
  body?: unknown,
): Promise<{ ok: true; body: unknown } | Failed> {
  try {
    const res = await fetchImpl(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    const reply: unknown = await res.json().catch(() => null);
    if (res.ok) return { ok: true, body: reply };
    const code = isObject(reply) ? reply.error : null;
    return failed(KNOWN_ERRORS.find((e) => e === code) ?? "network");
  } catch {
    return failed("network");
  }
}

export async function listTokens(
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; tokens: TokenInfo[]; envTokens: number } | Failed> {
  const r = await call(fetchImpl, URL_TOKENS);
  if (!r.ok) return r;
  if (!isObject(r.body) || !Array.isArray(r.body.tokens) || !r.body.tokens.every(isInfo)) {
    return failed("network");
  }
  const { tokens, envTokens } = r.body;
  return { ok: true, tokens, envTokens: typeof envTokens === "number" ? envTokens : 0 };
}

export async function createToken(
  name: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; token: string; info: TokenInfo } | Failed> {
  const r = await call(fetchImpl, URL_TOKENS, { name });
  if (!r.ok) return r;
  if (!isObject(r.body) || typeof r.body.token !== "string" || !isInfo(r.body)) {
    return failed("network");
  }
  const { id, createdAt } = r.body;
  return { ok: true, token: r.body.token, info: { id, name: r.body.name, createdAt } };
}

export async function revokeToken(
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | Failed> {
  const r = await call(fetchImpl, `${URL_TOKENS}/revoke`, { id });
  return r.ok ? { ok: true } : r;
}
