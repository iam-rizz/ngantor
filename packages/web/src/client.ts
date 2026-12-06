import type { ServerMessage } from "@ngantor/core";
import type { Store } from "./store";

export type Status = "connecting" | "open" | "reconnecting";

export interface ConnectOptions {
  url: string;
  store: Store;
  onStatus: (s: Status) => void;
  WebSocketImpl?: typeof WebSocket;
  setTimeout?: typeof setTimeout;
  clearTimeout?: typeof clearTimeout;
  doc?: Document;
  random?: () => number;
  now?: () => number;
  // Called on close 4001 so the owner can drop stale detail state (e.g. store.reset()).
  onSessionExpired?: () => void;
}

const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 30_000;
const JITTER = 0.2;
const SESSION_EXPIRED_LOOP_MS = 5000;
export const HEARTBEAT_INTERVAL_MS = 25_000;
export const HEARTBEAT_TIMEOUT_MS = 10_000;
const PING_FRAME = "ping";
const PONG_FRAME = "pong";
const WS_CONNECTING = 0;
const WS_OPEN = 1;

export function defaultWsUrl(loc: Location): string {
  return `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}/ws`;
}

export interface Connection {
  close(): void;
  reconnect(): void;
}

// The hub closes an expired detail socket with this code; the viewer should fall back to public at once.
const CLOSE_SESSION_EXPIRED = 4001;

export function connect(opts: ConnectOptions): Connection {
  const WS = opts.WebSocketImpl ?? WebSocket;
  const setT = opts.setTimeout ?? globalThis.setTimeout.bind(globalThis);
  const clearT = opts.clearTimeout ?? globalThis.clearTimeout.bind(globalThis);
  const doc = opts.doc ?? globalThis.document;
  const random = opts.random ?? Math.random;
  const now = opts.now ?? Date.now;
  let lastExpiredAt = Number.NEGATIVE_INFINITY;

  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let delay = BASE_DELAY_MS;
  let closed = false;

  let pingTimer: ReturnType<typeof setTimeout> | null = null;
  let pongTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPong = () => {
    if (pongTimer !== null) clearT(pongTimer);
    pongTimer = null;
  };

  const stopHeartbeat = () => {
    if (pingTimer !== null) clearT(pingTimer);
    pingTimer = null;
    clearPong();
  };

  // A half-open socket never fires close, so silence after a ping is treated as a dead connection.
  const startHeartbeat = (ws: WebSocket) => {
    stopHeartbeat();
    const ping = () => {
      if (ws !== socket) return;
      try {
        ws.send(PING_FRAME);
      } catch {
        // A failed send means the socket is unusable; the pong timeout below reconnects.
      }
      clearPong();
      pongTimer = setT(() => {
        if (ws !== socket) return;
        stopHeartbeat();
        socket = null;
        ws.close();
        scheduleReconnect();
      }, HEARTBEAT_TIMEOUT_MS);
      pingTimer = setT(ping, HEARTBEAT_INTERVAL_MS);
    };
    pingTimer = setT(ping, HEARTBEAT_INTERVAL_MS);
  };

  const cancelTimer = () => {
    if (timer !== null) clearT(timer);
    timer = null;
  };

  const scheduleReconnect = () => {
    opts.onStatus("reconnecting");
    const jitter = 1 + (random() * 2 - 1) * JITTER;
    const wait = Math.round(delay * jitter);
    delay = Math.min(delay * 2, MAX_DELAY_MS);
    cancelTimer();
    timer = setT(open, wait);
  };

  function open() {
    cancelTimer();
    stopHeartbeat();
    opts.onStatus("connecting");
    let ws: WebSocket;
    try {
      ws = new WS(opts.url);
    } catch {
      // The constructor throws on bad URLs or blocked mixed content; retry like a dropped connection.
      socket = null;
      scheduleReconnect();
      return;
    }
    socket = ws;
    ws.addEventListener("open", () => {
      if (ws !== socket) return;
      delay = BASE_DELAY_MS;
      opts.onStatus("open");
      startHeartbeat(ws);
    });
    ws.addEventListener("message", (e) => {
      if (ws !== socket) return;
      clearPong();
      const data = String((e as MessageEvent).data);
      if (data === PONG_FRAME) return;
      try {
        opts.store.apply(JSON.parse(data) as ServerMessage);
      } catch {
        // Malformed frame from the wire: drop it and keep the socket.
      }
    });
    ws.addEventListener("close", (e) => {
      if (ws !== socket || closed) return;
      stopHeartbeat();
      if ((e as CloseEvent).code === CLOSE_SESSION_EXPIRED) {
        opts.onSessionExpired?.();
        const t = now();
        const looping = t - lastExpiredAt < SESSION_EXPIRED_LOOP_MS;
        lastExpiredAt = t;
        // A repeat within seconds means reopening is not fixing it: back off normally.
        if (looping) {
          scheduleReconnect();
        } else {
          delay = BASE_DELAY_MS;
          open();
        }
        return;
      }
      scheduleReconnect();
    });
  }

  const onVisible = () => {
    if (closed || doc.visibilityState !== "visible") return;
    if (socket && (socket.readyState === WS_OPEN || socket.readyState === WS_CONNECTING)) return;
    open();
  };
  doc.addEventListener("visibilitychange", onVisible);
  open();

  return {
    reconnect() {
      if (closed) return;
      cancelTimer();
      stopHeartbeat();
      const old = socket;
      socket = null;
      old?.close();
      delay = BASE_DELAY_MS;
      open();
    },
    close() {
      closed = true;
      cancelTimer();
      stopHeartbeat();
      doc.removeEventListener("visibilitychange", onVisible);
      socket?.close();
      socket = null;
    },
  };
}
