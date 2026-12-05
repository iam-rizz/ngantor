import type { AgentState, Change, OfficeState, Spot, Status } from "./office";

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

export type ServerMessage =
  | { v: 1; type: "snapshot"; agents: PublicAgent[] }
  | { v: 1; type: "upsert"; agent: PublicAgent }
  | { v: 1; type: "leave"; id: string };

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
  const name = a.parentId !== null ? SUBAGENT_PUBLIC_NAME : `${a.label.name} ${a.ordinal}`;
  return { ...base, name };
}

export function publicSnapshot(state: OfficeState, mode: PublicLabels): ServerMessage {
  return {
    v: 1,
    type: "snapshot",
    agents: Object.values(state.agents).map((a) => toPublicAgent(a, mode)),
  };
}

export function publicMessages(
  state: OfficeState,
  changes: Change[],
  mode: PublicLabels,
): ServerMessage[] {
  const out: ServerMessage[] = [];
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
