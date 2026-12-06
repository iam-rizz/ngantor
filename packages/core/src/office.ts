import type { NgantorEvent, Source } from "./event";
import { HERMES_NAME } from "./hermes";

export type Status =
  | "arrived"
  | "coding"
  | "research"
  | "command"
  | "meeting"
  | "message"
  | "tool"
  | "active"
  | "waiting"
  | "error"
  | "idle";
export type Spot = "desk" | "shelf" | "meeting" | "sofa" | "door";

export interface AgentState {
  id: string;
  source: Source;
  parentId: string | null;
  label: { name: string; project?: string };
  ordinal: number;
  status: Status;
  spot: Spot;
  desk: number | null;
  lastEventAt: number;
  statusSince: number;
  detail?: Record<string, unknown>;
}

export interface OfficeState {
  agents: Record<string, AgentState>;
  ordinals: Record<string, number>;
  recent: NgantorEvent[];
}

export type Change = { type: "upsert"; id: string } | { type: "leave"; id: string };

export const MAX_AGENTS = 8;
export const DESK_COUNT = 8;
export const RECENT_LIMIT = 50;
export const RECENT_MAX_BYTES = 32_768;

export const emptyOffice = (): OfficeState => ({ agents: {}, ordinals: {}, recent: [] });

export const spotFor = (status: Status): Spot => {
  switch (status) {
    case "research":
      return "shelf";
    case "meeting":
      return "meeting";
    case "idle":
      return "sofa";
    default:
      return "desk";
  }
};

export const childrenOf = (agents: Record<string, AgentState>, id: string) =>
  Object.values(agents).filter((a) => a.parentId === id);

export function removeAgentTree(
  agents: Record<string, AgentState>,
  id: string,
): { agents: Record<string, AgentState>; removed: string[] } {
  if (!agents[id]) return { agents, removed: [] };
  const removed: string[] = [];
  const queue = [id];
  while (queue.length > 0) {
    const cur = queue.shift() as string;
    removed.push(cur);
    for (const child of childrenOf(agents, cur)) queue.push(child.id);
  }
  const next = { ...agents };
  for (const r of removed) delete next[r];
  return { agents: next, removed };
}

const freeDesk = (agents: Record<string, AgentState>): number | null => {
  const used = new Set(Object.values(agents).map((a) => a.desk));
  for (let i = 0; i < DESK_COUNT; i++) if (!used.has(i)) return i;
  return null;
};

const pickEviction = (
  agents: Record<string, AgentState>,
  keepId: string | null,
): AgentState | null => {
  const hasChild = new Set(Object.values(agents).map((a) => a.parentId));
  const candidates = Object.values(agents).filter(
    (a) => a.id !== keepId && a.status !== "waiting" && a.status !== "error" && !hasChild.has(a.id),
  );
  const oldest = (list: AgentState[]) =>
    list.reduce<AgentState | null>(
      (best, a) => (best === null || a.lastEventAt < best.lastEventAt ? a : best),
      null,
    );
  return oldest(candidates.filter((a) => a.status === "idle")) ?? oldest(candidates);
};

const statusFromEvent = (ev: NgantorEvent): Status => {
  switch (ev.kind) {
    case "session.start":
      return "arrived";
    case "waiting":
      return "waiting";
    case "error":
      return "error";
    case "subagent.start":
      return "meeting";
    default:
      return ev.activity ?? "active";
  }
};

interface Draft {
  agents: Record<string, AgentState>;
  ordinals: Record<string, number>;
  changes: Change[];
}

// Frees slots so that `slots` more characters fit under MAX_AGENTS. Returns false when every seat is protected.
const makeRoom = (d: Draft, slots: number, keepId: string | null, now: number): boolean => {
  while (Object.keys(d.agents).length + slots > MAX_AGENTS) {
    const victim = pickEviction(d.agents, keepId);
    if (!victim) return false;
    const parentId = victim.parentId;
    d.agents = removeAgentTree(d.agents, victim.id).agents;
    d.changes.push({ type: "leave", id: victim.id });
    const parent = parentId === null ? undefined : d.agents[parentId];
    if (
      parentId !== null &&
      parent &&
      parent.status === "meeting" &&
      childrenOf(d.agents, parentId).length === 0
    ) {
      d.agents[parentId] = { ...parent, status: "active", spot: "desk", statusSince: now };
      d.changes.push({ type: "upsert", id: parentId });
    }
  }
  return true;
};

// The name generic mode publishes and numbers by. A Hermes label carries the profile, which must stay private.
export const baseName = (a: { source: Source; label: { name: string } }): string =>
  a.source === "hermes" ? HERMES_NAME : a.label.name;

// Numbering restarts once the last agent with a name has left; it stays stable while any remains.
export const pruneOrdinals = (
  agents: Record<string, AgentState>,
  ordinals: Record<string, number>,
): Record<string, number> => {
  const live = new Set(Object.values(agents).map(baseName));
  return Object.fromEntries(Object.entries(ordinals).filter(([name]) => live.has(name)));
};

const nextOrdinal = (d: Draft, name: string): number => {
  // An eviction earlier in the same event may have removed the last agent with this name.
  const live = Object.values(d.agents).some((a) => baseName(a) === name);
  const ordinal = (live ? (d.ordinals[name] ?? 0) : 0) + 1;
  d.ordinals = { ...d.ordinals, [name]: ordinal };
  return ordinal;
};

// A new name is a new identity for numbering; a project-only change keeps the ordinal.
const relabel = (d: Draft, updated: AgentState, previous: AgentState): AgentState =>
  baseName(updated) === baseName(previous)
    ? updated
    : { ...updated, ordinal: nextOrdinal(d, baseName(updated)) };

// Adds a top-level agent; the caller must have made room first.
const admit = (
  d: Draft,
  base: Omit<AgentState, "ordinal" | "desk" | "spot">,
  status: Status,
  now: number,
): void => {
  d.agents = {
    ...d.agents,
    [base.id]: {
      ...base,
      ordinal: nextOrdinal(d, baseName(base)),
      status,
      spot: spotFor(status),
      desk: freeDesk(d.agents),
      statusSince: now,
    },
  };
};

export const setStatus = (
  a: AgentState,
  status: Status,
  now: number,
  ev: NgantorEvent | null,
): AgentState => {
  const next: AgentState = {
    ...a,
    status,
    spot: a.desk === null ? "meeting" : spotFor(status),
    lastEventAt: now,
    statusSince: status === a.status ? a.statusSince : now,
  };
  if (ev) {
    next.label = ev.label;
    if (ev.detail) next.detail = ev.detail;
    else delete next.detail;
  }
  return next;
};

// A parent stays in the meeting room while it has children; once the last one is gone it returns to its desk.
export const returnFromMeeting = (
  agents: Record<string, AgentState>,
  parentId: string,
  now: number,
): AgentState | null => {
  const parent = agents[parentId];
  if (parent?.status !== "meeting") return null;
  if (childrenOf(agents, parentId).length > 0) return null;
  return setStatus(parent, "active", now, null);
};

// Drops the oldest events until the serialized array fits. The newest event always stays.
const capRecent = (events: NgantorEvent[]): NgantorEvent[] => {
  const encoder = new TextEncoder();
  const sizes = events.map((e) => encoder.encode(JSON.stringify(e)).length);
  // "[" + "]" plus one comma between each pair of items.
  let total = 2 + Math.max(0, sizes.length - 1) + sizes.reduce((a, b) => a + b, 0);
  let drop = 0;
  while (total > RECENT_MAX_BYTES && events.length - drop > 1) {
    total -= (sizes[drop] ?? 0) + 1;
    drop++;
  }
  return drop === 0 ? events : events.slice(drop);
};

export function applyEvent(
  state: OfficeState,
  ev: NgantorEvent,
  now: number,
): { state: OfficeState; changes: Change[] } {
  const d: Draft = { agents: { ...state.agents }, ordinals: state.ordinals, changes: [] };
  const ignore = { state, changes: [] as Change[] };
  const id = ev.agentId;

  const baseFor = (agentId: string, parentId: string | null, label: AgentState["label"]) => {
    const b: Omit<AgentState, "ordinal" | "desk" | "spot" | "status" | "statusSince"> = {
      id: agentId,
      source: ev.source,
      parentId,
      label,
      lastEventAt: now,
    };
    return b as Omit<AgentState, "ordinal" | "desk" | "spot">;
  };

  // Creates or refreshes a child under ev.parentId (creating the parent when unknown). Shared by
  // subagent.start and by any event from an unknown agent that claims a parent.
  const admitChild = (): boolean => {
    const parentId = ev.parentId;
    if (parentId === null || parentId === id) return false;
    const needed = (d.agents[parentId] ? 0 : 1) + (d.agents[id] ? 0 : 1);
    if (!makeRoom(d, needed, parentId, now)) return false;
    const parent = d.agents[parentId];
    if (!parent) {
      // Parent unknown: the adapter's label belongs to the child, so use a generic parent label.
      const label: AgentState["label"] = { name: "Claude" };
      if (ev.label.project) label.project = ev.label.project;
      admit(d, baseFor(parentId, null, label), "meeting", now);
    } else {
      d.agents[parentId] = setStatus(parent, "meeting", now, null);
    }
    d.changes.push({ type: "upsert", id: parentId });
    const existing = d.agents[id];
    if (existing) {
      d.agents[id] = relabel(d, setStatus(existing, "meeting", now, ev), existing);
    } else {
      const status = statusFromEvent(ev);
      d.agents[id] = {
        ...baseFor(id, parentId, ev.label),
        ordinal: nextOrdinal(d, baseName(ev)),
        status,
        spot: "meeting",
        desk: null,
        statusSince: now,
      };
      if (ev.detail) d.agents[id].detail = ev.detail;
    }
    d.changes.push({ type: "upsert", id });
    return true;
  };

  // The event's parentId is a fallback for children stored without one.
  const endChild = (childId: string): boolean => {
    const child = d.agents[childId];
    const parentId = child ? (child.parentId ?? ev.parentId) : null;
    if (!child || parentId === null) return false;
    d.agents = removeAgentTree(d.agents, childId).agents;
    d.changes.push({ type: "leave", id: childId });
    const returned = returnFromMeeting(d.agents, parentId, now);
    if (returned) {
      d.agents[parentId] = returned;
      d.changes.push({ type: "upsert", id: parentId });
    }
    return true;
  };

  switch (ev.kind) {
    case "session.end": {
      if (d.agents[id] && (d.agents[id].parentId ?? ev.parentId) !== null) {
        if (!endChild(id)) return ignore;
        break;
      }
      const r = removeAgentTree(d.agents, id);
      if (r.removed.length === 0) return ignore;
      d.agents = r.agents;
      for (const rid of r.removed) d.changes.push({ type: "leave", id: rid });
      break;
    }
    case "subagent.start": {
      if (!admitChild()) return ignore;
      break;
    }
    case "subagent.end": {
      if (!endChild(id)) return ignore;
      break;
    }
    default: {
      const status = statusFromEvent(ev);
      const existing = d.agents[id];
      if (existing) {
        d.agents[id] = relabel(d, setStatus(existing, status, now, ev), existing);
      } else if (ev.parentId !== null) {
        if (!admitChild()) return ignore;
        break;
      } else {
        if (!makeRoom(d, 1, null, now)) return ignore;
        admit(d, baseFor(id, null, ev.label), status, now);
        if (ev.detail) d.agents[id].detail = ev.detail;
      }
      d.changes.push({ type: "upsert", id });
    }
  }

  const ordinals = pruneOrdinals(d.agents, d.ordinals);
  const recent = capRecent([...state.recent, ev].slice(-RECENT_LIMIT));
  return { state: { agents: d.agents, ordinals, recent }, changes: d.changes };
}
