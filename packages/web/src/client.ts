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
}

const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 30_000;
const JITTER = 0.2;
const WS_CONNECTING = 0;
const WS_OPEN = 1;

export function defaultWsUrl(loc: Location): string {
  return `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}/ws`;
}

export function connect(opts: ConnectOptions): { close(): void } {
  const WS = opts.WebSocketImpl ?? WebSocket;
  const setT = opts.setTimeout ?? globalThis.setTimeout.bind(globalThis);
  const clearT = opts.clearTimeout ?? globalThis.clearTimeout.bind(globalThis);
  const doc = opts.doc ?? globalThis.document;
  const random = opts.random ?? Math.random;

  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let delay = BASE_DELAY_MS;
  let closed = false;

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
    });
    ws.addEventListener("message", (e) => {
      if (ws !== socket) return;
      try {
        opts.store.apply(JSON.parse(String((e as MessageEvent).data)) as ServerMessage);
      } catch {
        // Malformed frame from the wire: drop it and keep the socket.
      }
    });
    ws.addEventListener("close", () => {
      if (ws !== socket || closed) return;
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
    close() {
      closed = true;
      cancelTimer();
      doc.removeEventListener("visibilitychange", onVisible);
      socket?.close();
      socket = null;
    },
  };
}
