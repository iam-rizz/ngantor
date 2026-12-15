import {
  bearerToken,
  clearSessionCookie,
  generateHermesSecret,
  generateToken,
  HERMES_MIN_SECRET_CHARS,
  type HermesOrigin,
  hermesIpKey,
  isHermesHost,
  isHermesSignature,
  isTokenShape,
  MAX_CREDENTIAL_CHARS,
  MIN_SESSION_SECRET_CHARS,
  mapHermes,
  type NgantorEvent,
  PBKDF2_MAX_ITERATIONS,
  type PublicLabels,
  parseEvent,
  parseHashList,
  readCookie,
  SESSION_COOKIE,
  sessionCookie,
  sha256Hex,
  signSession,
  timingSafeEqual,
  verifyBearer,
  verifyHermesSignature,
  verifyPassword,
  verifySession,
} from "@ngantor/core";
import { Hono } from "hono";
import type { LoginLock } from "./office";
import type { ClientInfo } from "./proxy";
import {
  type AddTokenResult,
  type HermesMachine,
  isTokenId,
  isTokenKind,
  machineName,
  TOKEN_ID_CHARS,
  type TokenInfo,
} from "./tokens";

export const MAX_BODY_BYTES = 8192;
// Hermes sends each hook's full kwargs, so pre_llm_call carries the whole conversation.
export const HERMES_MAX_BODY_BYTES = 1_048_576;
const MAX_LOGIN_BODY_BYTES = 1024;
const MAX_TOKEN_BODY_BYTES = 1024;
const UNKNOWN_IP = "unknown";
const HERMES_SIGNATURE_HEADER = "x-hermes-signature-256";
const HERMES_SOURCE_ID = "hermes";

export interface HubEnv {
  NGANTOR_TOKEN_HASHES?: string;
  NGANTOR_PUBLIC_LABELS?: string;
  NGANTOR_ADMIN_USER?: string;
  NGANTOR_ADMIN_PASSWORD_HASH?: string;
  NGANTOR_SESSION_SECRET?: string;
  NGANTOR_HERMES_SECRET?: string;
}

// What the routes need from the office, wherever it runs (a Durable Object stub or in-process).
export interface OfficePort {
  ingest(ev: NgantorEvent, credId: string): Promise<"ok" | "rate_limited">;
  checkLogin(ip: string): Promise<LoginLock>;
  loginSucceeded(ip: string): Promise<void>;
  hasToken(hash: string): Promise<boolean>;
  listTokens(): Promise<TokenInfo[]>;
  // With a secret the machine is a Hermes one.
  addToken(name: string, hash: string, secret?: string): Promise<AddTokenResult>;
  hermesMachine(id: string): Promise<HermesMachine | null>;
  revokeToken(id: string): Promise<boolean>;
}

export type WsChannel = { kind: "public" } | { kind: "detail"; exp: number };

export interface HubDeps<E extends HubEnv> {
  office(env: E): OfficePort;
  // Called after the session check; the runtime accepts the socket into `channel`.
  upgrade(req: Request, channel: WsChannel, env: E): Response | Promise<Response>;
  // Where the request came from, as far as this runtime can trust it.
  client(req: Request, env: E): ClientInfo;
}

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
  | "hermes_disabled"
  | "name_taken"
  | "token_limit"
  | "not_found";

const fail = (code: ErrorCode, status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 503) =>
  Response.json({ error: code }, { status });

// Structural check only; verifyPassword does the real work and never throws.
function validHashShape(hash: string): boolean {
  const parts = hash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return false;
  if (!parts[2] || !parts[3]) return false;
  const iterations = Number(parts[1]);
  return Number.isInteger(iterations) && iterations >= 1 && iterations <= PBKDF2_MAX_ITERATIONS;
}

export function loginConfig(env: HubEnv): { user: string; hash: string; secret: string } | null {
  const { NGANTOR_ADMIN_USER: user, NGANTOR_ADMIN_PASSWORD_HASH: hash } = env;
  const secret = env.NGANTOR_SESSION_SECRET;
  if (!user || !hash || !secret || secret.length < MIN_SESSION_SECRET_CHARS) return null;
  if (!validHashShape(hash)) return null;
  return { user, hash, secret };
}

export const publicLabels = (env: HubEnv): PublicLabels =>
  env.NGANTOR_PUBLIC_LABELS === "generic" ? "generic" : "project";

// A browser always sends Origin on cross-site POSTs; its absence means a non-browser client.
// The scheme comes from the resolved client: behind a TLS proxy the runtime's URL is still http.
const originOk = (req: Request, client: ClientInfo): boolean => {
  const origin = req.headers.get("origin");
  if (origin === null) return true;
  const url = new URL(req.url);
  return origin === `${client.secure ? "https:" : url.protocol}//${url.host}`;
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

// The parsed object, or the error response to send.
async function readJsonObject(
  req: Request,
  max: number,
): Promise<Record<string, unknown> | Response> {
  const mediaType = req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") return fail("unsupported_media_type", 415);
  const text = await readCapped(req, max);
  if (text === null) return fail("too_large", 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail("invalid", 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail("invalid", 400);
  return body as Record<string, unknown>;
}

export function createApp<E extends HubEnv>(deps: HubDeps<E>): Hono<{ Bindings: E }> {
  const app = new Hono<{ Bindings: E }>();

  // Tokens from the env list and tokens made on the web page are equally valid. The office is only
  // asked about plausible tokens, so junk requests do not wake it.
  const authenticate = async (header: string | null, env: E): Promise<string | null> => {
    const listed = await verifyBearer(header, parseHashList(env.NGANTOR_TOKEN_HASHES));
    if (listed.ok) return listed.credId;
    const token = bearerToken(header);
    if (token === null || !isTokenShape(token)) return null;
    const hash = await sha256Hex(token);
    return (await deps.office(env).hasToken(hash)) ? hash.slice(0, TOKEN_ID_CHARS) : null;
  };

  // Guards shared by the token routes; null means the request comes from the signed-in admin.
  const refuseNonAdmin = async (req: Request, env: E): Promise<Response | null> => {
    const config = loginConfig(env);
    if (!config) return fail("login_disabled", 503);
    const client = deps.client(req, env);
    if (!client.secure && !client.loopback) return fail("https_required", 403);
    if (req.method !== "GET" && !originOk(req, client)) return fail("bad_origin", 403);
    const cookie = readCookie(req.headers.get("cookie"), SESSION_COOKIE);
    const session = await verifySession(cookie, config.secret, config.user, Date.now());
    return session.ok ? null : fail("unauthorized", 401);
  };

  app.use("/auth/tokens/*", async (c, next) => {
    const refused = await refuseNonAdmin(c.req.raw, c.env);
    if (refused) c.res = refused;
    else await next();
    c.res.headers.set("Cache-Control", "no-store");
  });

  app.get("/auth/tokens", async (c) =>
    c.json({
      tokens: await deps.office(c.env).listTokens(),
      envTokens: parseHashList(c.env.NGANTOR_TOKEN_HASHES).length,
    }),
  );

  app.post("/auth/tokens", async (c) => {
    const body = await readJsonObject(c.req.raw, MAX_TOKEN_BODY_BYTES);
    if (body instanceof Response) return body;
    const kind = body.kind ?? "claude-code";
    const name = machineName(body.name);
    if (name === null || !isTokenKind(kind)) return fail("invalid", 400);
    const hermes = kind === "hermes";
    // The name becomes the machine part of the Hermes label and id, like ?host= does.
    if (hermes && !isHermesHost(name)) return fail("invalid", 400);
    const token = hermes ? generateHermesSecret() : generateToken();
    const hash = await sha256Hex(token);
    const added = await deps.office(c.env).addToken(name, hash, hermes ? token : undefined);
    if (!added.ok) return fail(added.error, 409);
    return c.json({ ...added.token, token }, 201);
  });

  app.post("/auth/tokens/revoke", async (c) => {
    const body = await readJsonObject(c.req.raw, MAX_TOKEN_BODY_BYTES);
    if (body instanceof Response) return body;
    if (typeof body.id !== "string") return fail("invalid", 400);
    if (!(await deps.office(c.env).revokeToken(body.id))) return fail("not_found", 404);
    return c.body(null, 204);
  });

  app.get("/healthz", (c) => c.json({ ok: true }));

  for (const route of ["claude-code", "generic"] as const) {
    app.post(`/ingest/${route}`, async (c) => {
      const text = await readCapped(c.req.raw);
      if (text === null) return fail("too_large", 413);

      const credId = await authenticate(c.req.header("authorization") ?? null, c.env);
      if (credId === null) return fail("unauthorized", 401);

      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return fail("invalid", 400);
      }
      if (
        route === "generic" &&
        typeof body === "object" &&
        body !== null &&
        !Array.isArray(body)
      ) {
        const rec = body as Record<string, unknown>;
        if (rec.source === undefined || rec.source === "") rec.source = "generic";
      }

      const parsed = parseEvent(body, new Date());
      if (!parsed.ok) return fail(parsed.error, 400);
      if (route === "claude-code" && parsed.event.source !== "claude-code") {
        return fail("wrong_source", 400);
      }

      const result = await deps.office(c.env).ingest(parsed.event, credId);
      if (result === "rate_limited") return fail("rate_limited", 429);
      return c.json({ ok: true }, 202);
    });
  }

  app.post("/ingest/hermes", async (c) => {
    const params = new URL(c.req.url).searchParams;
    const signature = c.req.header(HERMES_SIGNATURE_HEADER) ?? null;
    // A machine made on the page has its own secret; every other delivery uses the shared one.
    const machineId = params.get("machine");
    let machine: HermesMachine | null = null;
    if (machineId !== null) {
      if (!isTokenId(machineId) || !isHermesSignature(signature)) return fail("unauthorized", 401);
      machine = await deps.office(c.env).hermesMachine(machineId);
      if (!machine) return fail("unauthorized", 401);
    }
    const secret = machine?.secret ?? c.env.NGANTOR_HERMES_SECRET;
    if (!secret || secret.length < HERMES_MIN_SECRET_CHARS) return fail("hermes_disabled", 503);
    const bytes = await readCappedBytes(c.req.raw, HERMES_MAX_BODY_BYTES);
    if (bytes === null) return fail("too_large", 413);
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
    const host = machine?.name ?? params.get("host");
    if (host !== null && !isHermesHost(host)) return fail("invalid_host", 400);
    const { ip } = deps.client(c.req.raw, c.env);
    const origin: HermesOrigin | undefined =
      host !== null ? { host } : ip ? { ipKey: await hermesIpKey(ip, secret) } : undefined;
    const mapped = await mapHermes(body, origin);
    if (mapped.kind === "invalid") return fail("invalid", 400);
    if (mapped.kind === "ignored") return c.json({ ignored: true }, 202);

    const parsed = parseEvent(mapped.event, new Date());
    if (!parsed.ok) return fail(parsed.error, 400);
    const result = await deps.office(c.env).ingest(parsed.event, machineId ?? HERMES_SOURCE_ID);
    if (result === "rate_limited") return fail("rate_limited", 429);
    return c.json({ ok: true }, 202);
  });

  app.post("/auth/login", async (c) => {
    const config = loginConfig(c.env);
    if (!config) return fail("login_disabled", 503);
    const req = c.req.raw;
    const client = deps.client(req, c.env);
    // Before checkLogin so plain-http attempts never reserve a lockout slot.
    if (!client.secure && !client.loopback) return fail("https_required", 403);
    if (!originOk(req, client)) return fail("bad_origin", 403);
    const body = await readJsonObject(req, MAX_LOGIN_BODY_BYTES);
    if (body instanceof Response) return body;
    const { username, password } = body;
    if (
      typeof username !== "string" ||
      typeof password !== "string" ||
      username.length > MAX_CREDENTIAL_CHARS ||
      password.length > MAX_CREDENTIAL_CHARS
    ) {
      return fail("invalid", 400);
    }

    const ip = client.ip ?? UNKNOWN_IP;
    const office = deps.office(c.env);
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
      headers: { "Set-Cookie": sessionCookie(token, client.secure) },
    });
  });

  app.post("/auth/logout", (c) => {
    const req = c.req.raw;
    const client = deps.client(req, c.env);
    if (!originOk(req, client)) return fail("bad_origin", 403);
    return new Response(null, {
      status: 204,
      headers: { "Set-Cookie": clearSessionCookie(client.secure) },
    });
  });

  app.get("/ws", async (c) => {
    const req = c.req.raw;
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return Response.json({ error: "upgrade_required" }, { status: 426 });
    }
    let channel: WsChannel = { kind: "public" };
    const config = loginConfig(c.env);
    if (config) {
      const session = await verifySession(
        readCookie(req.headers.get("cookie"), SESSION_COOKIE),
        config.secret,
        config.user,
        Date.now(),
      );
      if (session.ok) channel = { kind: "detail", exp: session.exp };
    }
    return deps.upgrade(req, channel, c.env);
  });

  return app;
}
