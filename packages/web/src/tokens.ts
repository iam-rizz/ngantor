export type TokenKind = "claude-code" | "hermes";

export interface TokenInfo {
  id: string;
  name: string;
  kind: TokenKind;
  createdAt: string;
}

const KNOWN_ERRORS = ["unauthorized", "name_taken", "token_limit", "invalid", "not_found"] as const;
export type TokenError = (typeof KNOWN_ERRORS)[number] | "network";
type Failed = { ok: false; error: TokenError };

const URL_TOKENS = "/auth/tokens";

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
// A missing kind is a hub from before 0.5, which only made Claude Code tokens.
const parseInfo = (x: unknown): TokenInfo | null => {
  if (!isObject(x)) return null;
  const { id, name, createdAt } = x;
  if (typeof id !== "string" || typeof name !== "string" || typeof createdAt !== "string") {
    return null;
  }
  return { id, name, kind: x.kind === "hermes" ? "hermes" : "claude-code", createdAt };
};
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
  if (!isObject(r.body) || !Array.isArray(r.body.tokens)) return failed("network");
  const tokens = r.body.tokens.map(parseInfo).filter((t) => t !== null);
  if (tokens.length !== r.body.tokens.length) return failed("network");
  const { envTokens } = r.body;
  return { ok: true, tokens, envTokens: typeof envTokens === "number" ? envTokens : 0 };
}

export async function createToken(
  name: string,
  kind: TokenKind,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; token: string; info: TokenInfo } | Failed> {
  const r = await call(fetchImpl, URL_TOKENS, { name, kind });
  if (!r.ok) return r;
  const info = parseInfo(r.body);
  if (!isObject(r.body) || typeof r.body.token !== "string" || !info) return failed("network");
  return { ok: true, token: r.body.token, info };
}

export async function revokeToken(
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | Failed> {
  const r = await call(fetchImpl, `${URL_TOKENS}/revoke`, { id });
  return r.ok ? { ok: true } : r;
}
