import { join } from "node:path";
import {
  type ClientInfo,
  createApp,
  type HubEnv,
  OfficeCore,
  PING_FRAME,
  PONG_FRAME,
  PROXY_WARNING,
  publicLabels,
  resolveClient,
  WS_CLOSE_GOING_AWAY,
  type WsChannel,
} from "@ngantor/hub";
import type { Server } from "bun";
import type { NodeConfig } from "./config";
import { timerScheduler } from "./scheduler";
import { type BunSocket, BunSocketSet, type SocketData } from "./sockets";
import { serveStatic } from "./static";
import { openStore } from "./store";

const DB_FILE = "ngantor.sqlite";
const HOSTNAME = "0.0.0.0";
// Docker kills a container 10 seconds after SIGTERM; stalled requests are cut well before that.
const STOP_GRACE_MS = 5_000;
// Clients only ever send "ping"; Bun closes a socket that sends more with 1009.
const MAX_WS_MESSAGE_BYTES = 1024;
// Bun refuses larger bodies itself with a bare 413 before the app sees them. Kept at Cloudflare's
// 100 MB request limit so every body the app would refuse gets the app's {"error":"too_large"}.
const MAX_REQUEST_BODY_BYTES = 100 * 1024 * 1024;

// Same set as run_worker_first in apps/cloudflare/wrangler.jsonc; everything else is the web app.
const isApiPath = (path: string): boolean =>
  path === "/ws" || path === "/healthz" || path.startsWith("/ingest/") || path.startsWith("/auth/");

export interface RunningHub {
  port: number;
  stop(): Promise<void>;
}

export async function startServer(config: NodeConfig): Promise<RunningHub> {
  const dbPath = join(config.dataDir, DB_FILE);
  let store: ReturnType<typeof openStore>;
  try {
    store = openStore(dbPath);
  } catch (err) {
    throw new Error(`cannot open database at ${dbPath}: ${(err as Error).message}`);
  }

  const sockets = new BunSocketSet();
  // The timer can only fire after load() has set it, by which time `office` is initialised.
  const scheduler = timerScheduler(() => {
    office.alarm().catch((err) => console.error("alarm failed", err));
  });
  const office = new OfficeCore({
    store,
    scheduler,
    sockets,
    config: { labels: publicLabels(config.hub), adminUser: config.hub.NGANTOR_ADMIN_USER },
  });
  // Like blockConcurrencyWhile in the Durable Object: no request is served before state is loaded.
  await office.load();

  // Assigned right after Bun.serve returns, before the first request can arrive.
  let server: Server<SocketData> | undefined;
  let warnedProxy = false;
  const upgraded = new WeakSet<Request>();

  const client = (req: Request): ClientInfo => {
    const peer = server?.requestIP(req)?.address ?? null;
    const { untrustedProxy, ...info } = resolveClient(peer, req.headers, config.proxies);
    if (untrustedProxy && !warnedProxy) {
      warnedProxy = true;
      console.error(PROXY_WARNING(peer ?? "unknown"));
    }
    return info;
  };

  const upgrade = (req: Request, channel: WsChannel): Response => {
    if (!server?.upgrade(req, { data: { channel } })) {
      return Response.json({ error: "upgrade_required" }, { status: 426 });
    }
    upgraded.add(req);
    // Never sent: Bun has already answered 101, and fetch returns undefined for this request.
    return new Response(null);
  };

  const app = createApp<HubEnv>({ office: () => office, upgrade, client });

  server = Bun.serve<SocketData>({
    port: config.port,
    hostname: HOSTNAME,
    maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      const method = req.method;
      // Non-GET requests go to the app like on Cloudflare, where assets only answer GET and HEAD.
      if (!isApiPath(pathname) && (method === "GET" || method === "HEAD")) {
        return serveStatic(config.webDir, pathname);
      }
      const res = await app.fetch(req, config.hub);
      return upgraded.has(req) ? undefined : res;
    },
    websocket: {
      maxPayloadLength: MAX_WS_MESSAGE_BYTES,
      open(ws: BunSocket) {
        const { socket, channel } = sockets.add(ws);
        office.open(socket, channel);
      },
      // Public clients are read-only: only the heartbeat is answered, anything else is dropped.
      message(ws: BunSocket, message) {
        if (message === PING_FRAME) ws.send(PONG_FRAME);
      },
      close(ws: BunSocket) {
        sockets.remove(ws);
      },
    },
  });

  const running = server;
  let stopping: Promise<void> | undefined;
  return {
    port: running.port ?? config.port,
    stop() {
      stopping ??= (async () => {
        const done = running.stop();
        sockets.closeAll(WS_CLOSE_GOING_AWAY);
        const grace = Bun.sleep(STOP_GRACE_MS).then(() => "expired" as const);
        if ((await Promise.race([done, grace])) === "expired") {
          console.error("ngantor: requests still open after the grace period, closing them");
          await running.stop(true);
        }
        await scheduler.set(null);
        store.close();
      })();
      return stopping;
    },
  };
}
