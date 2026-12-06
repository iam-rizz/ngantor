export type LoginResult =
  | { ok: true }
  | {
      ok: false;
      error: "bad_credentials" | "locked" | "login_disabled" | "https_required" | "network";
      retryAfterS?: number;
    };

const HTTP_UNAUTHORIZED = 401;
const HTTP_TOO_MANY = 429;
const HTTP_FORBIDDEN = 403;
const HTTP_UNAVAILABLE = 503;

export async function login(
  username: string,
  password: string,
  fetchImpl: typeof fetch = fetch,
): Promise<LoginResult> {
  let res: Response;
  try {
    res = await fetchImpl("/auth/login", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
  } catch {
    return { ok: false, error: "network" };
  }
  if (res.ok) return { ok: true };
  if (res.status === HTTP_UNAUTHORIZED) return { ok: false, error: "bad_credentials" };
  if (res.status === HTTP_UNAVAILABLE) return { ok: false, error: "login_disabled" };
  if (res.status === HTTP_FORBIDDEN) {
    const body: unknown = await res.json().catch(() => null);
    const code =
      typeof body === "object" && body !== null ? (body as { error?: unknown }).error : null;
    if (code === "https_required") return { ok: false, error: "https_required" };
  }
  if (res.status === HTTP_TOO_MANY) {
    const raw = res.headers.get("retry-after");
    const secs = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
    return Number.isFinite(secs) && secs >= 0
      ? { ok: false, error: "locked", retryAfterS: secs }
      : { ok: false, error: "locked" };
  }
  // 400/403/413/415 and anything else are not actionable for the user: treat as a failed request.
  return { ok: false, error: "network" };
}

export async function logout(fetchImpl: typeof fetch = fetch): Promise<void> {
  try {
    await fetchImpl("/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
  } catch {
    // Best effort: the caller drops local state regardless.
  }
}
