import { type ClientInfo, createApp, type OfficePort, type WsChannel } from "@ngantor/hub";
import { Office } from "./office-do";

export { Office };

const OFFICE_NAME = "default";
const CHANNEL_HEADER_PREFIX = "x-ngantor-";
const CHANNEL_HEADER = "x-ngantor-channel";
const SESSION_EXP_HEADER = "x-ngantor-session-exp";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const officeStub = (env: Env) => env.OFFICE.get(env.OFFICE.idFromName(OFFICE_NAME));

// The Worker trusts the platform: cf-connecting-ip is set by Cloudflare and the request URL carries
// the scheme the client used. In workerd the URL hostname comes from the Host header, so loopback is
// not proof of a local client, but a real browser never sends `Host: localhost` to a public hub.
// X-Forwarded-* headers are never consulted.
function client(req: Request): ClientInfo {
  const url = new URL(req.url);
  return {
    ip: req.headers.get("cf-connecting-ip") || null,
    secure: url.protocol === "https:",
    loopback: LOOPBACK_HOSTS.has(url.hostname),
  };
}

function upgrade(req: Request, channel: WsChannel, env: Env): Promise<Response> {
  // The Worker is the only trust boundary: nothing a client sends under our prefix may reach the DO.
  const headers = new Headers(req.headers);
  for (const name of [...headers.keys()]) {
    if (name.toLowerCase().startsWith(CHANNEL_HEADER_PREFIX)) headers.delete(name);
  }
  headers.set(CHANNEL_HEADER, channel.kind);
  // The admin name is not forwarded: header values must be ByteStrings, so a name outside
  // Latin-1 would throw here. The DO reads it from NGANTOR_ADMIN_USER, which the session
  // was verified against.
  if (channel.kind === "detail") headers.set(SESSION_EXP_HEADER, String(channel.exp));
  return officeStub(env).fetch(new Request(req, { headers }));
}

const app = createApp<Env>({
  office: (env): OfficePort => officeStub(env),
  upgrade,
  client,
});

export default { fetch: app.fetch } satisfies ExportedHandler<Env>;
