import type { PublicAgent, ServerMessage } from "@ngantor/core";

export type StoreEvent = { type: "snapshot" | "upsert" | "leave"; id?: string };

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isAgent(x: unknown): x is PublicAgent {
  return isRecord(x) && typeof x.id === "string" && x.id !== "";
}

export class Store {
  agents = new Map<string, PublicAgent>();
  private listeners = new Set<(e: StoreEvent) => void>();

  // The wire is untrusted: malformed messages are dropped, never thrown.
  apply(msg: ServerMessage): void {
    const m: unknown = msg;
    if (!isRecord(m) || m.v !== 1) return;
    if (m.type === "snapshot" && Array.isArray(m.agents)) {
      this.agents = new Map(m.agents.filter(isAgent).map((a) => [a.id, a]));
      this.emit({ type: "snapshot" });
    } else if (m.type === "upsert" && isAgent(m.agent)) {
      this.agents.set(m.agent.id, m.agent);
      this.emit({ type: "upsert", id: m.agent.id });
    } else if (m.type === "leave" && typeof m.id === "string") {
      this.agents.delete(m.id);
      this.emit({ type: "leave", id: m.id });
    }
  }

  subscribe(fn: (e: StoreEvent) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(e: StoreEvent): void {
    for (const fn of this.listeners) fn(e);
  }
}
