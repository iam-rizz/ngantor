import {
  clearSessionCookie,
  HERMES_MIN_SECRET_CHARS,
  type HermesOrigin,
  hermesIpKey,
  isHermesHost,
  MAX_CREDENTIAL_CHARS,
  MIN_SESSION_SECRET_CHARS,
  mapHermes,
  PBKDF2_MAX_ITERATIONS,
  parseEvent,
  parseHashList,
  readCookie,
  SESSION_COOKIE,
  sessionCookie,
  signSession,
  timingSafeEqual,
  verifyBearer,
  verifyHermesSignature,
  verifyPassword,
  verifySession,
} from "@ngantor/core";
import { Hono } from "hono";
import { Office } from "./office-do";

export { Office };

const MAX_BODY_BYTES = 8192;
// Hermes sends each hook's full kwargs, so pre_llm_call carries the whole conversation.
const HERMES_MAX_BODY_BYTES = 1_048_576;
const MAX_LOGIN_BODY_BYTES = 1024;
const UNKNOWN_IP = "unknown";
const OFFICE_NAME = "default";
const CHANNEL_HEADER_PREFIX = "x-ngantor-";
const CHANNEL_HEADER = "x-ngantor-channel";
const SESSION_EXP_HEADER = "x-ngantor-session-exp";
const HERMES_SIGNATURE_HEADER = "x-hermes-signature-256";
const HERMES_SOURCE_ID = "hermes";
const PUBLIC_CHANNEL = "public";
const DETAIL_CHANNEL = "detail";

type ErrorCode =
  | "unauthorized"
  | "too_large"
  | "invalid"
  | "invalid_host"
  | "stale_event"
  | "unsupported_version"
  | "wrong_source"
  | "rate_limited"
  | "unsupported_media_type"
  | "bad_origin"
  | "bad_credentials"
  | "locked"
  | "login_disabled"
  | "https_required"
  | "hermes_disabled";

const fail = (code: ErrorCode, status: 400 | 401 | 403 | 413 | 415 | 429 | 503) =>
  Response.json({ error: code }, { status });

// Structural check only; verifyPassword does the real work and never throws.
function validHashShape(hash: string): boolean {
  const parts = hash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return false;
  if (!parts[2] || !parts[3]) return false;
  const iterations = Number(parts[1]);
  return Number.isInteger(iterations) && iterations >= 1 && iterations <= PBKDF2_MAX_ITERATIONS;
}

export function loginConfig(env: Env): { user: string; hash: string; secret: string } | null {
  const { NGANTOR_ADMIN_USER: user, NGANTOR_ADMIN_PASSWORD_HASH: hash } = env;
  const secret = env.NGANTOR_SESSION_SECRET;
  if (!user || !hash || !secret || secret.length < MIN_SESSION_SECRET_CHARS) return null;
  if (!validHashShape(hash)) return null;
  return { user, hash, secret };
}

export const isSecure = (req: Request): boolean => new URL(req.url).protocol === "https:";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// The Worker trusts the platform-provided request URL. In workerd its hostname comes from the Host
// header, so this is not proof of a local client, but a real browser never sends `Host: localhost` to a
// public hub. X-Forwarded-* headers are never consulted.
export const isLoopback = (url: URL): boolean => LOOPBACK_HOSTS.has(url.hostname);

// A browser always sends Origin on cross-site POSTs; its absence means a non-browser client.
const originOk = (req: Request): boolean => {
  const origin = req.headers.get("origin");
  return origin === null || origin === new URL(req.url).origin;
};

// Content-Length can lie or be absent (chunked), so the stream is read with a hard cap too.
async function readCappedBytes(req: Request, max = MAX_BODY_BYTES): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length"));
  if (declared > max) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    buf.set(c, offset);
    offset += c.byteLength;
  }
  return buf;
}

async function readCapped(req: Request, max = MAX_BODY_BYTES): Promise<string | null> {
  const bytes = await readCappedBytes(req, max);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

const app = new Hono<{ Bindings: Env }>();

for (const route of ["claude-code", "generic"] as const) {
  app.post(`/ingest/${route}`, async (c) => {
    const text = await readCapped(c.req.raw);
    if (text === null) return fail("too_large", 413);

    const auth = await verifyBearer(
      c.req.header("authorization") ?? null,
      parseHashList(c.env.NGANTOR_TOKEN_HASHES),
    );
    if (!auth.ok) return fail("unauthorized", 401);

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return fail("invalid", 400);
    }
    if (route === "generic" && typeof body === "object" && body !== null && !Array.isArray(body)) {
      const rec = body as Record<string, unknown>;
      if (rec.source === undefined || rec.source === "") rec.source = "generic";
    }

    const parsed = parseEvent(body, new Date());
    if (!parsed.ok) return fail(parsed.error, 400);
    if (route === "claude-code" && parsed.event.source !== "claude-code") {
      return fail("wrong_source", 400);
    }

    const stub = c.env.OFFICE.get(c.env.OFFICE.idFromName(OFFICE_NAME));
    const result = await stub.ingest(parsed.event, auth.credId);
    if (result === "rate_limited") return fail("rate_limited", 429);
    return c.json({ ok: true }, 202);
  });
}

app.post("/ingest/hermes", async (c) => {
  const secret = c.env.NGANTOR_HERMES_SECRET;
  if (!secret || secret.length < HERMES_MIN_SECRET_CHARS) return fail("hermes_disabled", 503);
  const bytes = await readCappedBytes(c.req.raw, HERMES_MAX_BODY_BYTES);
  if (bytes === null) return fail("too_large", 413);
  const signature = c.req.header(HERMES_SIGNATURE_HEADER) ?? null;
  if (!(await verifyHermesSignature(bytes, signature, secret))) return fail("unauthorized", 401);

  // The signature covers bytes, so a non-UTF-8 body is signed but still unparseable.
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return fail("invalid", 400);
  }
  // Hermes sends no machine name, so the hook URL may carry one; otherwise a keyed hash of the
  // sender IP keeps two machines with the same profile apart without storing the IP.
  const host = new URL(c.req.url).searchParams.get("host");
  if (host !== null && !isHermesHost(host)) return fail("invalid_host", 400);
  const ip = c.req.header("cf-connecting-ip");
  const origin: HermesOrigin | undefined =
    host !== null ? { host } : ip ? { ipKey: await hermesIpKey(ip, secret) } : undefined;
  const mapped = await mapHermes(body, origin);
  if (mapped.kind === "invalid") return fail("invalid", 400);
  if (mapped.kind === "ignored") return c.json({ ignored: true }, 202);

  const parsed = parseEvent(mapped.event, new Date());
  if (!parsed.ok) return fail(parsed.error, 400);
  const result = await officeStub(c.env).ingest(parsed.event, HERMES_SOURCE_ID);
  if (result === "rate_limited") return fail("rate_limited", 429);
  return c.json({ ok: true }, 202);
});

const officeStub = (env: Env) => env.OFFICE.get(env.OFFICE.idFromName(OFFICE_NAME));

app.post("/auth/login", async (c) => {
  const config = loginConfig(c.env);
  if (!config) return fail("login_disabled", 503);
  const req = c.req.raw;
  const url = new URL(req.url);
  // Before checkLogin so plain-http attempts never reserve a lockout slot.
  if (url.protocol !== "https:" && !isLoopback(url)) return fail("https_required", 403);
  if (!originOk(req)) return fail("bad_origin", 403);
  const mediaType = req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    return fail("unsupported_media_type", 415);
  }
  const text = await readCapped(req, MAX_LOGIN_BODY_BYTES);
  if (text === null) return fail("too_large", 413);

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail("invalid", 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail("invalid", 400);
  const { username, password } = body as Record<string, unknown>;
  if (
    typeof username !== "string" ||
    typeof password !== "string" ||
    username.length > MAX_CREDENTIAL_CHARS ||
    password.length > MAX_CREDENTIAL_CHARS
  ) {
    return fail("invalid", 400);
  }

  const ip = req.headers.get("cf-connecting-ip") || UNKNOWN_IP;
  const office = officeStub(c.env);
  // Checked (and the attempt reserved) before PBKDF2, so a locked IP costs no CPU and parallel guesses are counted.
  const lock = await office.checkLogin(ip);
  if (lock.locked) {
    const res = fail("locked", 429);
    res.headers.set("Retry-After", String(Math.ceil(lock.retryAfterMs / 1000)));
    return res;
  }

  // Always hash-compare, even for a wrong username, so timing does not reveal valid usernames.
  const passwordOk = await verifyPassword(password, config.hash);
  const userOk = timingSafeEqual(username, config.user);
  if (!(userOk && passwordOk)) {
    return fail("bad_credentials", 401);
  }
  await office.loginSucceeded(ip);
  const token = await signSession(config.user, config.secret, Date.now());
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": sessionCookie(token, isSecure(req)) },
  });
});

app.post("/auth/logout", (c) => {
  const req = c.req.raw;
  if (!originOk(req)) return fail("bad_origin", 403);
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": clearSessionCookie(isSecure(req)) },
  });
});

app.get("/ws", async (c) => {
  const req = c.req.raw;
  if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return Response.json({ error: "upgrade_required" }, { status: 426 });
  }
  // The Worker is the only trust boundary: nothing a client sends under our prefix may reach the DO.
  const headers = new Headers(req.headers);
  for (const name of [...headers.keys()]) {
    if (name.toLowerCase().startsWith(CHANNEL_HEADER_PREFIX)) headers.delete(name);
  }
  headers.set(CHANNEL_HEADER, PUBLIC_CHANNEL);
  const config = loginConfig(c.env);
  if (config) {
    const session = await verifySession(
      readCookie(req.headers.get("cookie"), SESSION_COOKIE),
      config.secret,
      config.user,
      Date.now(),
    );
    if (session.ok) {
      // The admin name is not forwarded: header values must be ByteStrings, so a name outside
      // Latin-1 would throw here. The DO reads it from NGANTOR_ADMIN_USER, which this session
      // was just verified against.
      headers.set(CHANNEL_HEADER, DETAIL_CHANNEL);
      headers.set(SESSION_EXP_HEADER, String(session.exp));
    }
  }
  return officeStub(c.env).fetch(new Request(req, { headers }));
});

export default { fetch: app.fetch } satisfies ExportedHandler<Env>;
