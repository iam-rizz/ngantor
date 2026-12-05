import type { NgantorEvent, Source } from "./event";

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

export const emptyOffice = (): OfficeState => ({ agents: {}, ordinals: {}, recent: [] });

const spotFor = (status: Status): Spot => {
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

const childrenOf = (agents: Record<string, AgentState>, id: string) =>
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

const pickEviction = (agents: Record<string, AgentState>): AgentState | null => {
  const hasChild = new Set(Object.values(agents).map((a) => a.parentId));
  const candidates = Object.values(agents).filter(
    (a) => a.desk !== null && a.status !== "waiting" && a.status !== "error" && !hasChild.has(a.id),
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

// Adds a top-level agent, evicting if the office is full. Returns false when every seat is protected.
const admit = (
  d: Draft,
  base: Omit<AgentState, "ordinal" | "desk" | "spot">,
  status: Status,
  now: number,
): boolean => {
  let desk = freeDesk(d.agents);
  if (desk === null) {
    const victim = pickEviction(d.agents);
    if (!victim) return false;
    d.agents = removeAgentTree(d.agents, victim.id).agents;
    d.changes.push({ type: "leave", id: victim.id });
    desk = victim.desk;
  }
  const ordinal = (d.ordinals[base.label.name] ?? 0) + 1;
  d.ordinals = { ...d.ordinals, [base.label.name]: ordinal };
  d.agents = {
    ...d.agents,
    [base.id]: { ...base, ordinal, status, spot: spotFor(status), desk, statusSince: now },
  };
  return true;
};

const setStatus = (a: AgentState, status: Status, now: number, ev: NgantorEvent): AgentState => {
  const next: AgentState = {
    ...a,
    status,
    spot: a.desk === null ? "meeting" : spotFor(status),
    lastEventAt: now,
    statusSince: status === a.status ? a.statusSince : now,
    label: ev.label,
  };
  if (ev.detail) next.detail = ev.detail;
  else delete next.detail;
  return next;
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

  switch (ev.kind) {
    case "session.end": {
      const r = removeAgentTree(d.agents, id);
      if (r.removed.length === 0) return ignore;
      d.agents = r.agents;
      for (const rid of r.removed) d.changes.push({ type: "leave", id: rid });
      break;
    }
    case "subagent.start": {
      const parentId = ev.parentId;
      if (parentId === null) return ignore;
      if (!d.agents[parentId]) {
        // Parent unknown: the adapter's label belongs to the child, so use a generic parent label.
        const label: AgentState["label"] = { name: "Claude" };
        if (ev.label.project) label.project = ev.label.project;
        if (!admit(d, baseFor(parentId, null, label), "meeting", now)) return ignore;
        d.changes.push({ type: "upsert", id: parentId });
      } else {
        d.agents[parentId] = setStatus(d.agents[parentId], "meeting", now, {
          ...ev,
          label: d.agents[parentId].label,
        });
        d.changes.push({ type: "upsert", id: parentId });
      }
      const existing = d.agents[id];
      if (existing) {
        d.agents[id] = setStatus(existing, "meeting", now, ev);
      } else {
        const ordinal = (d.ordinals[ev.label.name] ?? 0) + 1;
        d.ordinals = { ...d.ordinals, [ev.label.name]: ordinal };
        d.agents[id] = {
          ...baseFor(id, parentId, ev.label),
          ordinal,
          status: "meeting",
          spot: "meeting",
          desk: null,
          statusSince: now,
        };
        if (ev.detail) d.agents[id].detail = ev.detail;
      }
      d.changes.push({ type: "upsert", id });
      break;
    }
    case "subagent.end": {
      const child = d.agents[id];
      if (!child || child.parentId === null) return ignore;
      const parentId = child.parentId;
      d.agents = removeAgentTree(d.agents, id).agents;
      d.changes.push({ type: "leave", id });
      const parent = d.agents[parentId];
      if (parent && parent.status === "meeting" && childrenOf(d.agents, parentId).length === 0) {
        d.agents[parentId] = setStatus(parent, "active", now, { ...ev, label: parent.label });
        d.changes.push({ type: "upsert", id: parentId });
      }
      break;
    }
    default: {
      const status = statusFromEvent(ev);
      const existing = d.agents[id];
      if (existing) {
        d.agents[id] = setStatus(existing, status, now, ev);
      } else {
        if (!admit(d, baseFor(id, null, ev.label), status, now)) return ignore;
        if (ev.detail) d.agents[id].detail = ev.detail;
      }
      d.changes.push({ type: "upsert", id });
    }
  }

  const recent = [...state.recent, ev].slice(-RECENT_LIMIT);
  return { state: { agents: d.agents, ordinals: d.ordinals, recent }, changes: d.changes };
}
