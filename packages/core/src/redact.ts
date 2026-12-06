import type { Activity, Kind, NgantorEvent, Source } from "./event";
import type { AgentState, Change, OfficeState, Spot, Status } from "./office";
import { baseName } from "./office";

export type PublicLabels = "project" | "generic";

export interface PublicAgent {
  id: string;
  parentId: string | null;
  name: string;
  project?: string;
  status: Status;
  spot: Spot;
  desk: number | null;
  since: string;
}

export interface DetailAgent extends PublicAgent {
  source: Source;
  detail?: Record<string, unknown>;
}

export interface ActivityItem {
  at: string;
  agentId: string;
  name: string;
  project?: string;
  kind: Kind;
  activity?: Activity;
  detail?: Record<string, unknown>;
}

export type PublicMessage =
  | { v: 1; type: "snapshot"; mode: "public"; agents: PublicAgent[] }
  | { v: 1; type: "upsert"; agent: PublicAgent }
  | { v: 1; type: "leave"; id: string };

export type DetailMessage =
  | {
      v: 1;
      type: "snapshot";
      mode: "detail";
      user: string;
      agents: DetailAgent[];
      activity: ActivityItem[];
    }
  | { v: 1; type: "upsert"; agent: DetailAgent }
  | { v: 1; type: "leave"; id: string }
  | { v: 1; type: "activity"; item: ActivityItem };

export type ServerMessage = PublicMessage | DetailMessage;

export const SUBAGENT_PUBLIC_NAME = "Asisten";

// Allowlist: every public field is copied explicitly so new AgentState fields stay private by default.
export function toPublicAgent(a: AgentState, mode: PublicLabels): PublicAgent {
  const base = {
    id: a.id,
    parentId: a.parentId,
    status: a.status,
    spot: a.spot,
    desk: a.desk,
    since: new Date(a.statusSince).toISOString(),
  };
  if (mode === "project") {
    return {
      ...base,
      name: a.label.name,
      ...(a.label.project !== undefined ? { project: a.label.project } : {}),
    };
  }
  const name = a.parentId !== null ? SUBAGENT_PUBLIC_NAME : `${baseName(a)} ${a.ordinal}`;
  return { ...base, name };
}

export function publicSnapshot(state: OfficeState, mode: PublicLabels): PublicMessage {
  return {
    v: 1,
    type: "snapshot",
    mode: "public",
    agents: Object.values(state.agents).map((a) => toPublicAgent(a, mode)),
  };
}

export function publicMessages(
  state: OfficeState,
  changes: Change[],
  mode: PublicLabels,
): PublicMessage[] {
  const out: PublicMessage[] = [];
  for (const c of changes) {
    if (c.type === "leave") {
      out.push({ v: 1, type: "leave", id: c.id });
      continue;
    }
    const a = state.agents[c.id];
    if (a) out.push({ v: 1, type: "upsert", agent: toPublicAgent(a, mode) });
  }
  return out;
}

// Detail channel: only for authenticated sockets. Real labels always; detail was masked and size-limited at ingest.
export function toDetailAgent(a: AgentState): DetailAgent {
  return {
    ...toPublicAgent(a, "project"),
    source: a.source,
    ...(a.detail !== undefined ? { detail: a.detail } : {}),
  };
}

export function toActivityItem(ev: NgantorEvent): ActivityItem {
  return {
    at: ev.ts,
    agentId: ev.agentId,
    name: ev.label.name,
    ...(ev.label.project !== undefined ? { project: ev.label.project } : {}),
    kind: ev.kind,
    ...(ev.activity !== undefined ? { activity: ev.activity } : {}),
    ...(ev.detail !== undefined ? { detail: ev.detail } : {}),
  };
}

export function detailSnapshot(state: OfficeState, user: string): DetailMessage {
  return {
    v: 1,
    type: "snapshot",
    mode: "detail",
    user,
    agents: Object.values(state.agents).map(toDetailAgent),
    activity: state.recent.map(toActivityItem),
  };
}

export function detailMessages(state: OfficeState, changes: Change[]): DetailMessage[] {
  const out: DetailMessage[] = [];
  for (const c of changes) {
    if (c.type === "leave") {
      out.push({ v: 1, type: "leave", id: c.id });
      continue;
    }
    const a = state.agents[c.id];
    if (a) out.push({ v: 1, type: "upsert", agent: toDetailAgent(a) });
  }
  return out;
}
