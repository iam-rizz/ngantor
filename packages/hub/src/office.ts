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
  publicMessages,
  publicSnapshot,
  RateLimiter,
  recordLoginFailure,
  type ServerMessage,
  tick,
  timingSafeEqual,
  toActivityItem,
} from "@ngantor/core";
import type { Channel, HubSocket, KvStore, OfficeConfig, Scheduler, SocketSet } from "./ports";
import {
  type AddTokenResult,
  type HermesMachine,
  type MachineToken,
  planAddToken,
  type TokenInfo,
  tokenInfo,
} from "./tokens";

export const STATE_KEY = "state";
export const LOGIN_FAILURES_KEY = "login-failures";
export const MACHINE_TOKENS_KEY = "machine-tokens";
export const EVENTS_PER_SECOND = 20;
export const PING_FRAME = "ping";
export const PONG_FRAME = "pong";
export const WS_CLOSE_GOING_AWAY = 1001;
export const WS_CLOSE_SESSION_EXPIRED = 4001;

export type LoginLock = ReturnType<typeof loginLocked>;

export interface OfficeDeps {
  store: KvStore;
  scheduler: Scheduler;
  sockets: SocketSet;
  config: OfficeConfig;
}

// The office object without its runtime: state, persistence order, fan-out and timers.
// Each runtime supplies storage, the alarm and its accepted sockets through the ports.
export class OfficeCore {
  private office: OfficeState = emptyOffice();
  private loginFailures: LoginFailures = Object.create(null);
  private tokens: readonly MachineToken[] = [];
  private readonly store: KvStore;
  private readonly scheduler: Scheduler;
  private readonly sockets: SocketSet;
  private readonly config: OfficeConfig;
  private readonly now: () => number;
  private readonly limiter: RateLimiter;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: OfficeDeps) {
    this.store = deps.store;
    this.scheduler = deps.scheduler;
    this.sockets = deps.sockets;
    this.config = deps.config;
    this.now = deps.config.now ?? (() => Date.now());
    this.limiter = new RateLimiter({ perSecond: EVENTS_PER_SECOND, now: this.now });
  }

  // The in-memory office. A replacement must already be persisted: setting it neither writes
  // nor broadcasts (the Worker tests age agents this way before forcing the alarm).
  get state(): OfficeState {
    return this.office;
  }

  set state(next: OfficeState) {
    this.office = next;
  }

  async load(): Promise<void> {
    this.office = (await this.store.get<OfficeState>(STATE_KEY)) ?? emptyOffice();
    const stored = await this.store.get<LoginFailures>(LOGIN_FAILURES_KEY);
    // Rebuilt on a null-prototype object: the stored copy is plain and IP keys are attacker-influenced.
    this.loginFailures = Object.assign(Object.create(null), stored ?? {});
    this.tokens = (await this.store.get<MachineToken[]>(MACHINE_TOKENS_KEY)) ?? [];
    await this.reschedule();
  }

  // Called once the runtime has accepted the socket into `channel`. A detail request without
  // an admin user or a session expiry gets the public view.
  open(socket: HubSocket, channel: Channel): void {
    const user = this.config.adminUser;
    if (channel === "detail" && user && socket.exp !== null) {
      if (this.now() >= socket.exp) {
        this.closeExpired(socket);
      } else {
        this.safeSend(socket, detailSnapshot(this.office, user));
      }
      return;
    }
    this.safeSend(socket, publicSnapshot(this.office, this.config.labels));
  }

  async ingest(ev: NgantorEvent, credId: string): Promise<"ok" | "rate_limited"> {
    if (!this.limiter.allow(credId)) return "rate_limited";
    return this.exclusive(() => this.apply(ev));
  }

  private async apply(ev: NgantorEvent): Promise<"ok"> {
    const prev = this.office;
    const { state, changes } = applyEvent(prev, ev, this.now());
    if (changes.length > 0) await this.commit(state, changes);
    // applyEvent hands back the same state object when it ignores an event; anything else was accepted.
    if (state !== prev) {
      // With no changes, recent is only updated in memory (0.1a commit rule: no write without a change).
      this.office = state;
      this.broadcastDetail({ v: 1, type: "activity", item: toActivityItem(ev) });
    }
    await this.reschedule();
    return "ok";
  }

  // Reserves the attempt as a failure in the same call that checks the lock, so parallel
  // requests cannot all pass before any of them is counted. Success clears it afterwards.
  checkLogin(ip: string): Promise<LoginLock> {
    return this.exclusive(() => this.reserveLogin(ip));
  }

  private async reserveLogin(ip: string): Promise<LoginLock> {
    const now = this.now();
    const lock = loginLocked(this.loginFailures, ip, now);
    if (lock.locked) return lock;
    this.loginFailures = recordLoginFailure(this.loginFailures, ip, now);
    await this.store.put(LOGIN_FAILURES_KEY, this.loginFailures);
    return lock;
  }

  loginSucceeded(ip: string): Promise<void> {
    return this.exclusive(async () => {
      if (!Object.hasOwn(this.loginFailures, ip)) return;
      this.loginFailures = clearLoginFailures(this.loginFailures, ip);
      await this.store.put(LOGIN_FAILURES_KEY, this.loginFailures);
    });
  }

  alarm(): Promise<void> {
    return this.exclusive(async () => {
      const { state, changes } = tick(this.office, this.now());
      if (changes.length > 0) await this.commit(state, changes);
      await this.reschedule();
    });
  }

  async hasToken(hash: string): Promise<boolean> {
    let found = false;
    for (const t of this.tokens) {
      if (t.secret === undefined && timingSafeEqual(hash, t.hash)) found = true;
    }
    return found;
  }

  async hermesMachine(id: string): Promise<HermesMachine | null> {
    const found = this.tokens.find((t) => t.id === id);
    return found?.secret === undefined ? null : { name: found.name, secret: found.secret };
  }

  async listTokens(): Promise<TokenInfo[]> {
    return this.tokens.map(tokenInfo);
  }

  addToken(name: string, hash: string, secret?: string): Promise<AddTokenResult> {
    return this.exclusive(async () => {
      const plan = planAddToken(this.tokens, name, hash, this.now(), secret);
      if (!plan.ok) return plan;
      await this.saveTokens([...this.tokens, plan.token]);
      return { ok: true, token: tokenInfo(plan.token) };
    });
  }

  revokeToken(id: string): Promise<boolean> {
    return this.exclusive(async () => {
      const rest = this.tokens.filter((t) => t.id !== id);
      if (rest.length === this.tokens.length) return false;
      await this.saveTokens(rest);
      return true;
    });
  }

  private async saveTokens(tokens: readonly MachineToken[]): Promise<void> {
    await this.store.put(MACHINE_TOKENS_KEY, tokens);
    this.tokens = tokens;
  }

  // Every operation reads memory, awaits storage, then writes memory. One at a time, so two that
  // arrive together cannot both start from the same state and drop each other's change.
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }

  // Memory only changes after the put succeeds, so a failed write never leaks unsaved state to clients.
  private async commit(state: OfficeState, changes: Change[]): Promise<void> {
    await this.store.put(STATE_KEY, state);
    this.office = state;
    for (const msg of publicMessages(state, changes, this.config.labels)) this.broadcast(msg);
    for (const msg of detailMessages(state, changes)) this.broadcastDetail(msg);
  }

  private async reschedule(): Promise<void> {
    await this.scheduler.set(nextDeadline(this.office));
  }

  private broadcast(msg: ServerMessage): void {
    for (const socket of this.sockets.list("public")) this.safeSend(socket, msg);
  }

  // Expiry is enforced per frame: a socket whose session ran out is closed instead of sent to.
  // Open sockets are not re-checked against the session secret; rotating it must drop them
  // (the Cloudflare deploy restarts the object; other runtimes must close detail sockets).
  private broadcastDetail(msg: DetailMessage): void {
    const now = this.now();
    for (const socket of this.sockets.list("detail")) {
      if (socket.exp === null || now >= socket.exp) {
        this.closeExpired(socket);
        continue;
      }
      this.safeSend(socket, msg);
    }
  }

  private closeExpired(socket: HubSocket): void {
    try {
      socket.close(WS_CLOSE_SESSION_EXPIRED, "session_expired");
    } catch (err) {
      console.warn("websocket close failed", err);
    }
  }

  private safeSend(socket: HubSocket, msg: ServerMessage): void {
    try {
      socket.send(JSON.stringify(msg));
    } catch (err) {
      console.warn("websocket send failed", err);
    }
  }
}
