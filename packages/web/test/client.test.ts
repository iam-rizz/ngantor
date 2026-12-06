import { describe, expect, it } from "vitest";
import { connect, defaultWsUrl } from "../src/client";
import { Store } from "../src/store";

class FakeWS {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWS[] = [];
  readyState = 0;
  listeners = new Map<string, ((e: unknown) => void)[]>();
  static failNext = 0;
  constructor(public url: string) {
    if (FakeWS.failNext > 0) {
      FakeWS.failNext--;
      throw new Error("SecurityError");
    }
    FakeWS.instances.push(this);
  }
  addEventListener(t: string, fn: (e: unknown) => void) {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), fn]);
  }
  removeEventListener(t: string, fn: (e: unknown) => void) {
    this.listeners.set(
      t,
      (this.listeners.get(t) ?? []).filter((f) => f !== fn),
    );
  }
  emit(t: string, e: unknown = {}) {
    for (const f of this.listeners.get(t) ?? []) f(e);
  }
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  drop(code?: number) {
    this.readyState = 3;
    this.emit("close", code === undefined ? {} : { code });
  }
  close() {
    this.readyState = 3;
  }
}

function setup(random = () => 0.5, failNext = 0, clock = { t: 0 }) {
  FakeWS.instances = [];
  FakeWS.failNext = failNext;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  const statuses: string[] = [];
  const doc = document.implementation.createHTMLDocument("t");
  const expired = { count: 0 };
  const store = new Store();
  const handle = connect({
    url: "ws://x/ws",
    store,
    onStatus: (s) => statuses.push(s),
    WebSocketImpl: FakeWS as unknown as typeof WebSocket,
    setTimeout: ((fn: () => void, ms: number) => {
      timers.set(next, { fn, ms });
      return next++;
    }) as unknown as typeof setTimeout,
    clearTimeout: ((id: number) => {
      timers.delete(id);
    }) as unknown as typeof clearTimeout,
    doc,
    random,
    now: () => clock.t,
    onSessionExpired: () => {
      expired.count++;
    },
  });
  const pending = () => [...timers.values()];
  const fire = () => {
    const [id, t] = [...timers.entries()][0] as [number, { fn: () => void }];
    timers.delete(id);
    t.fn();
  };
  const last = () => FakeWS.instances[FakeWS.instances.length - 1] as FakeWS;
  return { store, handle, statuses, doc, pending, fire, last, timers, expired, clock };
}

describe("defaultWsUrl", () => {
  it("maps https to wss and http to ws", () => {
    expect(defaultWsUrl({ protocol: "https:", host: "a.dev" } as Location)).toBe("wss://a.dev/ws");
    expect(defaultWsUrl({ protocol: "http:", host: "localhost:5173" } as Location)).toBe(
      "ws://localhost:5173/ws",
    );
  });
});

describe("connect", () => {
  it("applies messages and reports status", () => {
    const t = setup();
    expect(t.statuses).toEqual(["connecting"]);
    t.last().open();
    expect(t.statuses).toEqual(["connecting", "open"]);
    t.last().emit("message", {
      data: JSON.stringify({ v: 1, type: "leave", id: "zz" }),
    });
    t.last().emit("message", { data: "{not json" });
    expect(t.store.agents.size).toBe(0);
  });

  it("reconnects with exponential backoff capped at 30 s", () => {
    const t = setup(() => 0.5); // jitter factor exactly 1
    const delays: number[] = [];
    for (let i = 0; i < 8; i++) {
      t.last().drop();
      const p = t.pending();
      expect(p).toHaveLength(1);
      delays.push((p[0] as { ms: number }).ms);
      t.fire();
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
    expect(FakeWS.instances).toHaveLength(9);
  });

  it("a throwing WebSocket constructor reports reconnecting and retries with backoff", () => {
    const t = setup(() => 0.5, 2);
    expect(t.statuses).toEqual(["connecting", "reconnecting"]);
    expect(t.pending().map((p) => p.ms)).toEqual([1000]);
    t.fire();
    expect(t.pending().map((p) => p.ms)).toEqual([2000]);
    t.fire();
    expect(FakeWS.instances).toHaveLength(1);
    expect(t.statuses.at(-1)).toBe("connecting");
  });

  it("applies +-20% jitter", () => {
    const lo = setup(() => 0);
    lo.last().drop();
    expect(lo.pending()[0]?.ms).toBe(800);
    const hi = setup(() => 1);
    hi.last().drop();
    expect(hi.pending()[0]?.ms).toBe(1200);
  });

  it("resets backoff to 1 s after a successful open", () => {
    const t = setup();
    t.last().drop();
    t.fire();
    t.last().drop();
    t.fire();
    t.last().open();
    t.last().drop();
    expect(t.pending()[0]?.ms).toBe(1000);
  });

  it("reports reconnecting status on close", () => {
    const t = setup();
    t.last().open();
    t.last().drop();
    expect(t.statuses.at(-1)).toBe("reconnecting");
    t.fire();
    expect(t.statuses.at(-1)).toBe("connecting");
  });

  it("reconnects immediately on visibilitychange", () => {
    const t = setup();
    for (let i = 0; i < 5; i++) {
      t.last().drop();
      t.fire();
    }
    t.last().drop();
    expect(t.pending()[0]?.ms).toBe(30000);
    const before = FakeWS.instances.length;
    Object.defineProperty(t.doc, "visibilityState", { value: "visible", configurable: true });
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(FakeWS.instances).toHaveLength(before + 1);
    expect(t.pending()).toHaveLength(0);
  });

  it("does not open a second socket on visibilitychange while connecting or open", () => {
    const t = setup();
    Object.defineProperty(t.doc, "visibilityState", { value: "visible", configurable: true });
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(FakeWS.instances).toHaveLength(1);
    t.last().open();
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(FakeWS.instances).toHaveLength(1);
  });

  it("close() stops reconnecting and removes listeners", () => {
    const t = setup();
    t.last().open();
    t.handle.close();
    t.last().drop();
    expect(t.pending()).toHaveLength(0);
    Object.defineProperty(t.doc, "visibilityState", { value: "visible", configurable: true });
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(FakeWS.instances).toHaveLength(1);
  });

  it("reconnects immediately after close code 4001", () => {
    const t = setup();
    for (let i = 0; i < 3; i++) {
      t.last().drop();
      t.fire();
    }
    const before = FakeWS.instances.length;
    t.last().drop(4001);
    expect(FakeWS.instances).toHaveLength(before + 1);
    expect(t.pending()).toHaveLength(0);
    expect(t.statuses.at(-1)).toBe("connecting");
    t.last().drop();
    expect(t.pending()[0]?.ms).toBe(1000);
  });

  it("reconnect() opens a fresh socket at once", () => {
    const t = setup();
    t.last().open();
    for (let i = 0; i < 3; i++) {
      t.last().drop();
      t.fire();
    }
    t.last().drop();
    expect(t.pending()[0]?.ms).toBe(8000);
    const old = t.last();
    t.handle.reconnect();
    expect(FakeWS.instances).toHaveLength(5);
    expect(t.last()).not.toBe(old);
    expect(t.pending()).toHaveLength(0);
    old.drop();
    expect(t.pending()).toHaveLength(0);
    t.last().drop();
    expect(t.pending()[0]?.ms).toBe(1000);
  });

  it("reconnect() after close() does nothing", () => {
    const t = setup();
    t.handle.close();
    t.handle.reconnect();
    expect(FakeWS.instances).toHaveLength(1);
  });

  it("calls onSessionExpired on 4001 and falls back to backoff on a repeat within 5 s", () => {
    const t = setup();
    t.last().drop(4001);
    expect(t.expired.count).toBe(1);
    expect(FakeWS.instances).toHaveLength(2);
    t.clock.t = 4000;
    t.last().drop(4001);
    expect(t.expired.count).toBe(2);
    expect(FakeWS.instances).toHaveLength(2);
    expect(t.pending()).toHaveLength(1);
    expect(t.statuses.at(-1)).toBe("reconnecting");
    t.fire();
    t.clock.t = 20000;
    t.last().drop(4001);
    expect(FakeWS.instances).toHaveLength(4);
  });
});
