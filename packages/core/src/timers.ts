import type { AgentState, Change, OfficeState } from "./office";
import { childrenOf, pruneOrdinals, removeAgentTree, returnFromMeeting, spotFor } from "./office";

export const IDLE_AFTER_MS = 300_000;
export const LEAVE_AFTER_MS = 1_800_000;
// A request to the user (Telegram clarify, approval) can sit for hours; it must not walk home while open.
export const WAITING_LEAVE_AFTER_MS = 86_400_000;

// Agents waiting on the user or in error stay visible as such; only the leave timer applies to them.
// A parent with assistants stays at the meeting table, so it never goes idle while it has children.
const canIdle = (agents: Record<string, AgentState>, a: AgentState) =>
  a.status !== "idle" &&
  a.status !== "waiting" &&
  a.status !== "error" &&
  childrenOf(agents, a.id).length === 0;

// A busy subagent keeps its parent present, so the leave clock follows the freshest event in the family.
const lastActivity = (agents: Record<string, AgentState>, a: AgentState) =>
  childrenOf(agents, a.id).reduce((m, c) => Math.max(m, c.lastEventAt), a.lastEventAt);

// The whole family leaves together, so one waiting member holds it for the longer window.
const leaveAfter = (agents: Record<string, AgentState>, a: AgentState) =>
  [a, ...childrenOf(agents, a.id)].some((m) => m.status === "waiting")
    ? WAITING_LEAVE_AFTER_MS
    : LEAVE_AFTER_MS;

export function tick(state: OfficeState, now: number): { state: OfficeState; changes: Change[] } {
  let agents = state.agents;
  const leaves: Change[] = [];
  const touched = new Set<string>();

  for (const a of Object.values(state.agents)) {
    if (!agents[a.id] || now - lastActivity(agents, a) < leaveAfter(agents, a)) continue;
    const parentId = a.parentId;
    const r = removeAgentTree(agents, a.id);
    agents = r.agents;
    for (const id of r.removed) {
      leaves.push({ type: "leave", id });
      touched.delete(id);
    }
    const parent = parentId === null ? undefined : agents[parentId];
    const returned = parentId === null || !parent ? null : returnFromMeeting(agents, parentId, now);
    if (parentId !== null && parent && returned) {
      // Returning to the desk is not a real event, so the parent keeps its own timers.
      agents = { ...agents, [parentId]: { ...returned, lastEventAt: parent.lastEventAt } };
      touched.add(parentId);
    }
  }

  for (const a of Object.values(agents)) {
    if (!canIdle(agents, a) || now - a.lastEventAt < IDLE_AFTER_MS) continue;
    agents = {
      ...agents,
      [a.id]: {
        ...a,
        status: "idle",
        spot: a.desk === null ? "meeting" : spotFor("idle"),
        statusSince: now,
      },
    };
    touched.add(a.id);
  }

  if (leaves.length === 0 && touched.size === 0) return { state, changes: [] };
  const upserts: Change[] = [...touched].map((id) => ({ type: "upsert", id }));
  const ordinals = leaves.length > 0 ? pruneOrdinals(agents, state.ordinals) : state.ordinals;
  return { state: { ...state, agents, ordinals }, changes: [...leaves, ...upserts] };
}

export function nextDeadline(state: OfficeState): number | null {
  let earliest: number | null = null;
  for (const a of Object.values(state.agents)) {
    const at = canIdle(state.agents, a)
      ? a.lastEventAt + IDLE_AFTER_MS
      : lastActivity(state.agents, a) + leaveAfter(state.agents, a);
    if (earliest === null || at < earliest) earliest = at;
  }
  return earliest;
}
