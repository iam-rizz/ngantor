import type { ActivityItem, DetailAgent, PublicAgent, ServerMessage } from "@ngantor/core";
import { feedText } from "./detail";
import { STATUS_LABEL, safeStatus } from "./labels";

export type StoreEvent = { type: "snapshot" | "upsert" | "leave" | "activity"; id?: string };

export const FEED_LIMIT = 30;

export interface FeedItem {
  at: string;
  agentId: string;
  name: string;
  project?: string;
  text: string;
}

const KINDS = new Set([
  "session.start",
  "session.end",
  "activity",
  "waiting",
  "error",
  "subagent.start",
  "subagent.end",
]);

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isAgent(x: unknown): x is PublicAgent {
  return (
    isRecord(x) &&
    typeof x.id === "string" &&
    x.id !== "" &&
    typeof x.name === "string" &&
    typeof x.since === "string"
  );
}

function isActivity(x: unknown): x is ActivityItem {
  return (
    isRecord(x) &&
    typeof x.at === "string" &&
    typeof x.agentId === "string" &&
    typeof x.name === "string" &&
    typeof x.kind === "string" &&
    KINDS.has(x.kind) &&
    (x.project === undefined || typeof x.project === "string") &&
    (x.activity === undefined || typeof x.activity === "string") &&
    (x.detail === undefined || isRecord(x.detail))
  );
}

function toFeedItem(item: ActivityItem): FeedItem {
  return {
    at: item.at,
    agentId: item.agentId,
    name: item.name,
    ...(item.project !== undefined ? { project: item.project } : {}),
    text: feedText(item),
  };
}

// A public snapshot must never carry detail fields, even if a misbehaving server sent them.
function toPublic(a: PublicAgent): PublicAgent {
  return {
    id: a.id,
    parentId: a.parentId,
    name: a.name,
    ...(a.project !== undefined ? { project: a.project } : {}),
    status: a.status,
    spot: a.spot,
    desk: a.desk,
    since: a.since,
  };
}

export class Store {
  agents = new Map<string, PublicAgent | DetailAgent>();
  mode: "public" | "detail" = "public";
  user: string | null = null;
  feed: FeedItem[] = [];
  private listeners = new Set<(e: StoreEvent) => void>();

  // The wire is untrusted: malformed messages are dropped, never thrown.
  apply(msg: ServerMessage): void {
    const m: unknown = msg;
    if (!isRecord(m) || m.v !== 1) return;
    if (m.type === "snapshot" && m.mode === "detail") {
      if (typeof m.user !== "string" || !Array.isArray(m.agents) || !Array.isArray(m.activity)) {
        return;
      }
      this.mode = "detail";
      this.user = m.user;
      this.agents = new Map((m.agents as unknown[]).filter(isAgent).map((a) => [a.id, a]));
      // The wire is oldest first; the feed is newest first.
      this.feed = (m.activity as unknown[])
        .filter(isActivity)
        .reverse()
        .slice(0, FEED_LIMIT)
        .map(toFeedItem);
      this.emit({ type: "snapshot" });
    } else if (m.type === "snapshot" && m.mode === "public" && Array.isArray(m.agents)) {
      this.mode = "public";
      this.user = null;
      this.feed = [];
      this.agents = new Map(
        (m.agents as unknown[]).filter(isAgent).map((a) => [a.id, toPublic(a)]),
      );
      this.emit({ type: "snapshot" });
    } else if (m.type === "upsert" && isAgent(m.agent)) {
      const prev = this.agents.get(m.agent.id);
      const agent = this.mode === "public" ? toPublic(m.agent) : m.agent;
      if (this.mode === "public" && prev?.status !== agent.status) {
        this.pushFeed({
          at: agent.since,
          agentId: agent.id,
          name: agent.name,
          ...(agent.project !== undefined ? { project: agent.project } : {}),
          text: STATUS_LABEL[safeStatus(agent.status)].toLowerCase(),
        });
      }
      this.agents.set(agent.id, agent);
      this.emit({ type: "upsert", id: agent.id });
    } else if (m.type === "leave" && typeof m.id === "string") {
      this.agents.delete(m.id);
      this.emit({ type: "leave", id: m.id });
    } else if (m.type === "activity" && this.mode === "detail" && isActivity(m.item)) {
      this.pushFeed(toFeedItem(m.item));
      this.emit({ type: "activity" });
    }
  }

  // Downgrades to public on login, logout or an expired session until the next snapshot lands.
  // The roster stays (stripped of detail) so the selection survives and the scene sees no
  // one leave; the next snapshot removes anyone who is really gone.
  reset(): void {
    this.mode = "public";
    this.user = null;
    this.feed = [];
    this.agents = new Map([...this.agents.values()].map((a) => [a.id, toPublic(a)]));
    this.emit({ type: "snapshot" });
  }

  private pushFeed(item: FeedItem): void {
    this.feed = [item, ...this.feed].slice(0, FEED_LIMIT);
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
