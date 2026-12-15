import { DurableObject } from "cloudflare:workers";
import type { NgantorEvent, OfficeState } from "@ngantor/core";
import {
  type AddTokenResult,
  type Channel,
  type HermesMachine,
  type HubSocket,
  type LoginLock,
  OfficeCore,
  PING_FRAME,
  PONG_FRAME,
  type TokenInfo,
  WS_CLOSE_GOING_AWAY,
} from "@ngantor/hub";

const PUBLIC_TAG: Channel = "public";
const DETAIL_TAG: Channel = "detail";

interface DetailAttachment {
  user: string;
  exp: number;
}

// Sockets outlive hibernation but this object does not, so expiry travels in the serialized attachment.
function hubSocket(ws: WebSocket): HubSocket {
  const att = ws.deserializeAttachment() as DetailAttachment | null;
  return {
    send: (text) => ws.send(text),
    close: (code, reason) => ws.close(code, reason),
    exp: att ? att.exp : null,
  };
}

export class Office extends DurableObject<Env> {
  private readonly core: OfficeCore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered by the runtime without waking the object, so heartbeats stay free while it hibernates.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING_FRAME, PONG_FRAME));
    const storage = ctx.storage;
    this.core = new OfficeCore({
      store: {
        get: (key) => storage.get(key),
        put: (key, value) => storage.put(key, value),
      },
      scheduler: {
        set: (at) => (at === null ? storage.deleteAlarm() : storage.setAlarm(at)),
      },
      sockets: {
        list: (channel) => ctx.getWebSockets(channel).map(hubSocket),
      },
      config: {
        labels: env.NGANTOR_PUBLIC_LABELS === "generic" ? "generic" : "project",
        adminUser: env.NGANTOR_ADMIN_USER,
      },
    });
    ctx.blockConcurrencyWhile(() => this.core.load());
  }

  // Kept on the object so the Worker tests can age agents in place, as they did before OfficeCore.
  get state(): OfficeState {
    return this.core.state;
  }

  set state(next: OfficeState) {
    this.core.state = next;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return Response.json({ error: "upgrade_required" }, { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    // Headers come from the Worker, which strips client-supplied x-ngantor-* before setting them.
    // The detail channel is only set after the session was verified against NGANTOR_ADMIN_USER,
    // so that is the signed-in user's name.
    const user = this.env.NGANTOR_ADMIN_USER;
    const exp = Number(request.headers.get("x-ngantor-session-exp"));
    if (request.headers.get("x-ngantor-channel") === DETAIL_TAG && user && Number.isFinite(exp)) {
      const attachment: DetailAttachment = { user, exp };
      this.ctx.acceptWebSocket(server, [DETAIL_TAG]);
      server.serializeAttachment(attachment);
      this.core.open(hubSocket(server), DETAIL_TAG);
    } else {
      this.ctx.acceptWebSocket(server, [PUBLIC_TAG]);
      this.core.open(hubSocket(server), PUBLIC_TAG);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  // Public clients are read-only; anything they send is dropped.
  webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): void {}

  webSocketClose(ws: WebSocket, code: number): void {
    // 1005/1006 are reserved and cannot be sent back in a close frame.
    const reply = code === 1005 || code === 1006 ? WS_CLOSE_GOING_AWAY : code;
    try {
      ws.close(reply);
    } catch (err) {
      console.warn("websocket close failed", err);
    }
  }

  webSocketError(ws: WebSocket, err: unknown): void {
    console.warn("websocket error", err);
    try {
      ws.close(WS_CLOSE_GOING_AWAY);
    } catch {
      // Already closed; nothing left to clean up.
    }
  }

  ingest(ev: NgantorEvent, credId: string): Promise<"ok" | "rate_limited"> {
    return this.core.ingest(ev, credId);
  }

  checkLogin(ip: string): Promise<LoginLock> {
    return this.core.checkLogin(ip);
  }

  loginSucceeded(ip: string): Promise<void> {
    return this.core.loginSucceeded(ip);
  }

  hasToken(hash: string): Promise<boolean> {
    return this.core.hasToken(hash);
  }

  hermesMachine(id: string): Promise<HermesMachine | null> {
    return this.core.hermesMachine(id);
  }

  listTokens(): Promise<TokenInfo[]> {
    return this.core.listTokens();
  }

  addToken(name: string, hash: string, secret?: string): Promise<AddTokenResult> {
    return this.core.addToken(name, hash, secret);
  }

  revokeToken(id: string): Promise<boolean> {
    return this.core.revokeToken(id);
  }

  alarm(): Promise<void> {
    return this.core.alarm();
  }
}
