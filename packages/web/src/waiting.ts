const MS_PER_MINUTE = 60_000;
const WAITING = "Menunggu kamu";

export function waitingLabel(sinceIso: string, now: number): string {
  const since = Date.parse(sinceIso);
  if (Number.isNaN(since)) return WAITING;
  const minutes = Math.floor(Math.max(0, now - since) / MS_PER_MINUTE);
  return `${WAITING} · ${minutes < 1 ? "< 1" : minutes} mnt`;
}

export function waitingCount(agents: Iterable<{ status: string }>): number {
  let n = 0;
  for (const a of agents) if (a.status === "waiting") n++;
  return n;
}

export function headerText(total: number, waiting: number): string {
  return `${total} agent di kantor${waiting > 0 ? ` · ${waiting} menunggu kamu` : ""}`;
}

export function titleText(name: string, waiting: number): string {
  return waiting > 0 ? `(${waiting}) ${name}` : name;
}
