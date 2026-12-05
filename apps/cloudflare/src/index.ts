import { parseEvent, parseHashList, verifyBearer } from "@ngantor/core";
import { Hono } from "hono";
import { Office } from "./office-do";

export { Office };

const MAX_BODY_BYTES = 8192;
const OFFICE_NAME = "default";

type ErrorCode =
  | "unauthorized"
  | "too_large"
  | "invalid"
  | "stale_event"
  | "unsupported_version"
  | "wrong_source"
  | "rate_limited";

const fail = (code: ErrorCode, status: 400 | 401 | 413 | 429) =>
  Response.json({ error: code }, { status });

// Content-Length can lie or be absent (chunked), so the stream is read with a hard cap too.
async function readCapped(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (declared > MAX_BODY_BYTES) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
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
  return new TextDecoder().decode(buf);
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

app.get("/ws", (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
    return Response.json({ error: "upgrade_required" }, { status: 426 });
  }
  const stub = c.env.OFFICE.get(c.env.OFFICE.idFromName(OFFICE_NAME));
  return stub.fetch(c.req.raw);
});

export default { fetch: app.fetch } satisfies ExportedHandler<Env>;
