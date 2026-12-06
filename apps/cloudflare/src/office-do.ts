import { DurableObject } from "cloudflare:workers";
import {
  applyEvent,
  type Change,
  clearLoginFailures,
  type DetailMessage,
  detailMessages,
  detailSnapshot,
  emptyOffice,
  type LoginFailures,
  loginLocked,
  type NgantorEvent,
  nextDeadline,
  type OfficeState,
  type PublicLabels,
  publicMessages,
  publicSnapshot,
  RateLimiter,
  recordLoginFailure,
  type ServerMessage,
  tick,
  toActivityItem,
} from "@ngantor/core";

const STATE_KEY = "state";
const LOGIN_FAILURES_KEY = "login-failures";
const EVENTS_PER_SECOND = 20;
const PUBLIC_TAG = "public";
const DETAIL_TAG = "detail";
const PING_FRAME = "ping";
const PONG_FRAME = "pong";
const WS_CLOSE_GOING_AWAY = 1001;
const WS_CLOSE_SESSION_EXPIRED = 4001;

interface DetailAttachment {
  user: string;
  exp: number;
}

export class Office extends DurableObject<Env> {
  private state: OfficeState = emptyOffice();
  private loginFailures: LoginFailures = Object.create(null);
  private readonly limiter = new RateLimiter({
    perSecond: EVENTS_PER_SECOND,
    now: () => Date.now(),
  });

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered by the runtime without waking the object, so heartbeats stay free while it hibernates.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING_FRAME, PONG_FRAME));
    ctx.blockConcurrencyWhile(async () => {
      this.state = (await ctx.storage.get<OfficeState>(STATE_KEY)) ?? emptyOffice();
      const stored = await ctx.storage.get<LoginFailures>(LOGIN_FAILURES_KEY);
      // Rebuilt on a null-prototype object: the stored copy is plain and IP keys are attacker-influenced.
      this.loginFailures = Object.assign(Object.create(null), stored ?? {});
    });
  }

  private get labels(): PublicLabels {
    return this.env.NGANTOR_PUBLIC_LABELS === "generic" ? "generic" : "project";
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
      if (Date.now() >= exp) {
        this.closeExpired(server);
      } else {
        this.safeSend(server, detailSnapshot(this.state, user));
      }
    } else {
      this.ctx.acceptWebSocket(server, [PUBLIC_TAG]);
      this.safeSend(server, publicSnapshot(this.state, this.labels));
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

  async ingest(ev: NgantorEvent, credId: string): Promise<"ok" | "rate_limited"> {
    if (!this.limiter.allow(credId)) return "rate_limited";
    const prev = this.state;
    const { state, changes } = applyEvent(prev, ev, Date.now());
    if (changes.length > 0) await this.commit(state, changes);
    // applyEvent hands back the same state object when it ignores an event; anything else was accepted.
    if (state !== prev) {
      // With no changes, recent is only updated in memory (0.1a commit rule: no write without a change).
      this.state = state;
      this.broadcastDetail({ v: 1, type: "activity", item: toActivityItem(ev) });
    }
    await this.reschedule();
    return "ok";
  }

  // Reserves the attempt as a failure in the same call that checks the lock, so parallel
  // requests cannot all pass before any of them is counted. Success clears it afterwards.
  async checkLogin(ip: string): Promise<ReturnType<typeof loginLocked>> {
    const now = Date.now();
    const lock = loginLocked(this.loginFailures, ip, now);
    if (lock.locked) return lock;
    // Memory is updated before the await so a concurrent call sees the reservation.
    this.loginFailures = recordLoginFailure(this.loginFailures, ip, now);
    await this.ctx.storage.put(LOGIN_FAILURES_KEY, this.loginFailures);
    return lock;
  }

  async loginSucceeded(ip: string): Promise<void> {
    if (!Object.hasOwn(this.loginFailures, ip)) return;
    this.loginFailures = clearLoginFailures(this.loginFailures, ip);
    await this.ctx.storage.put(LOGIN_FAILURES_KEY, this.loginFailures);
  }

  async alarm(): Promise<void> {
    const { state, changes } = tick(this.state, Date.now());
    if (changes.length > 0) await this.commit(state, changes);
    await this.reschedule();
  }

  // Memory only changes after the put succeeds, so a failed write never leaks unsaved state to clients.
  private async commit(state: OfficeState, changes: Change[]): Promise<void> {
    await this.ctx.storage.put(STATE_KEY, state);
    this.state = state;
    for (const msg of publicMessages(state, changes, this.labels)) this.broadcast(msg);
    for (const msg of detailMessages(state, changes)) this.broadcastDetail(msg);
  }

  private async reschedule(): Promise<void> {
    const deadline = nextDeadline(this.state);
    if (deadline === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(deadline);
  }

  private broadcast(msg: ServerMessage): void {
    for (const ws of this.ctx.getWebSockets(PUBLIC_TAG)) this.safeSend(ws, msg);
  }

  // Expiry is enforced per frame: a socket whose session ran out is closed instead of sent to.
  // Open sockets are not re-checked against NGANTOR_SESSION_SECRET. Rotating it signs everyone
  // out only because `wrangler secret put` deploys a new version, which restarts this object and
  // drops its sockets; any rotation path without a redeploy must close detail sockets itself.
  private broadcastDetail(msg: DetailMessage): void {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets(DETAIL_TAG)) {
      const att = ws.deserializeAttachment() as DetailAttachment | null;
      if (!att || now >= att.exp) {
        this.closeExpired(ws);
        continue;
      }
      this.safeSend(ws, msg);
    }
  }

  private closeExpired(ws: WebSocket): void {
    try {
      ws.close(WS_CLOSE_SESSION_EXPIRED, "session_expired");
    } catch (err) {
      console.warn("websocket close failed", err);
    }
  }

  private safeSend(ws: WebSocket, msg: ServerMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch (err) {
      console.warn("websocket send failed", err);
    }
  }
}
