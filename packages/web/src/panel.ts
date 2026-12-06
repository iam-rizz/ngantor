import type { DetailAgent, PublicAgent, Status } from "@ngantor/core";
import { describeDetail, sourceLabel } from "./detail";
import { STATUS_LABEL, safeStatus } from "./labels";
import type { FeedItem } from "./store";
import { waitingLabel } from "./waiting";

export { STATUS_LABEL, safeStatus };

// TODO(Rizz): set the real repository owner before release.
export const REPO_URL = "https://github.com/iam-rizz/ngantor";

export const FEED_SHOWN = 14;
export const HISTORY_SHOWN = 5;

export interface PanelView {
  agents: (PublicAgent | DetailAgent)[];
  selected: string | null;
  mode: "public" | "detail";
  feed: FeedItem[];
  now: number;
}

export const EMPTY_TEXT = "Kantor sepi. Belum ada agent yang bekerja.";

const LEGEND: { chip: string; status: Status; what: string; why: string }[] = [
  { chip: "Coding", status: "coding", what: "Duduk di meja, layar hijau", why: "Edit, Write" },
  {
    chip: "Riset",
    status: "research",
    what: "Jalan ke rak buku",
    why: "Read, WebSearch, WebFetch",
  },
  { chip: "Perintah", status: "command", what: "Di meja, ikon terminal", why: "Bash, test, build" },
  {
    chip: "Rapat",
    status: "meeting",
    what: "Ke meja rapat bersama asisten",
    why: "Subagent mulai",
  },
  { chip: "Pesan", status: "message", what: "Amplop di atas kepala", why: "Pesan masuk (Hermes)" },
  {
    chip: "Menunggu",
    status: "waiting",
    what: "Di meja, tangan terangkat",
    why: "Butuh izin atau jawabanmu",
  },
  {
    chip: "Masalah",
    status: "error",
    what: "Tanda seru, layar merah berkedip",
    why: "Error, test gagal",
  },
  { chip: "Idle", status: "idle", what: "Ke sofa atau pantry", why: "Tidak ada event 5 menit" },
  {
    chip: "Pulang",
    status: "idle",
    what: "Jalan keluar lewat pintu",
    why: "Idle 30 menit, sesi selesai",
  },
];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Groups (a parent plus its subagents) are ranked by their most urgent member: waiting, then
// error, then the rest in desk order. A subagent whose parent is gone stands alone.
export function orderAgents(agents: PublicAgent[]): PublicAgent[] {
  const ids = new Set(agents.map((a) => a.id));
  const isTop = (a: PublicAgent) => a.parentId === null || !ids.has(a.parentId);
  const byDesk = (a: PublicAgent, b: PublicAgent) =>
    (a.desk ?? Number.MAX_SAFE_INTEGER) - (b.desk ?? Number.MAX_SAFE_INTEGER) ||
    a.since.localeCompare(b.since) ||
    a.id.localeCompare(b.id);
  const groups = agents.filter(isTop).map((parent) => ({
    members: [parent, ...agents.filter((a) => a.parentId === parent.id && !isTop(a)).sort(byDesk)],
  }));
  const waitingSince = (members: PublicAgent[]) =>
    members.filter((m) => m.status === "waiting").map((m) => m.since);
  const rank = (members: PublicAgent[]) =>
    waitingSince(members).length > 0 ? 0 : members.some((m) => m.status === "error") ? 1 : 2;
  const earliest = (members: PublicAgent[]) => waitingSince(members).sort()[0] ?? "";
  groups.sort(
    (a, b) =>
      rank(a.members) - rank(b.members) ||
      (rank(a.members) === 0 ? earliest(a.members).localeCompare(earliest(b.members)) : 0) ||
      byDesk(a.members[0] as PublicAgent, b.members[0] as PublicAgent),
  );
  return groups.flatMap((g) => g.members);
}

const timeFmt = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit" });

function row(a: PublicAgent, selected: boolean, now: number): HTMLButtonElement {
  const status = safeStatus(a.status);
  const button = el("button", status === "waiting" ? "row row-waiting" : "row");
  button.type = "button";
  button.dataset.id = a.id;
  button.setAttribute("aria-current", String(selected));

  button.append(el("span", `dot dot-${status}`));
  const who = el("span", "who", a.name);
  const meta = [a.project, a.parentId !== null ? "asisten" : undefined].filter(Boolean).join(" · ");
  const small = el("small", undefined, meta ? `${meta} · ` : "");
  const since = new Date(a.since);
  // The waiting badge already shows how long, and the extra text overflows a phone-width row.
  if (status !== "waiting" && !Number.isNaN(since.getTime())) {
    const time = el("time", undefined, `sejak ${timeFmt.format(since)}`);
    time.dateTime = since.toISOString();
    small.append(time);
  }
  who.append(small);
  button.append(who);
  const label = status === "waiting" ? waitingLabel(a.since, now) : STATUS_LABEL[status];
  button.append(el("i", `st st-${status}`, label));
  return button;
}

function legend(): HTMLElement {
  const card = el("section", "card legendcard");
  card.append(el("h2", undefined, "Arti gerakan"));
  const list = el("ul", "legend");
  for (const item of LEGEND) {
    const li = el("li");
    li.append(el("i", `st st-${item.status}`, item.chip));
    const text = el("div");
    text.append(el("b", undefined, item.what), el("span", undefined, item.why));
    li.append(text);
    list.append(li);
  }
  card.append(list);
  return card;
}

function clock(iso: string): HTMLTimeElement | undefined {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  const time = el("time", undefined, timeFmt.format(d));
  time.dateTime = d.toISOString();
  return time;
}

function isDetailAgent(a: PublicAgent | DetailAgent): a is DetailAgent {
  return "source" in a;
}

function detailCard(view: PanelView): HTMLElement {
  const card = el("section", "card detail");
  const agent = view.agents.find((a) => a.id === view.selected);
  if (!agent) {
    card.append(
      el("h2", undefined, "Detail"),
      el(
        "p",
        "hint-text",
        "Ketuk karakter di kantor atau nama di daftar untuk melihat apa yang sedang dikerjakan.",
      ),
    );
    return card;
  }

  const status = safeStatus(agent.status);
  card.append(el("h2", undefined, agent.name));
  const head = el("p");
  head.append(el("i", `st st-${status}`, STATUS_LABEL[status]));
  const since = clock(agent.since);
  if (since) {
    since.textContent = `sejak ${since.textContent}`;
    since.className = "since";
    head.append(" ", since);
  }
  card.append(head);

  if (view.mode !== "detail" || !isDetailAgent(agent)) {
    const lock = el("div", "lock");
    lock.append(el("span", undefined, "Detail tugas disembunyikan untuk publik."));
    const btn = el("button", "btn", "Masuk untuk lihat");
    btn.type = "button";
    btn.dataset.action = "login";
    lock.append(btn);
    card.append(lock);
    return card;
  }

  const parent = view.agents.find((a) => a.id === agent.parentId);
  const kv = el("dl", "kv");
  const now = describeDetail(agent.detail);
  const nowValue = el("dd");
  nowValue.append(el("code", undefined, now === "" ? "—" : now));
  kv.append(el("dt", undefined, "Sekarang"), nowValue);
  kv.append(el("dt", undefined, "Sumber"), el("dd", undefined, sourceLabel(agent, parent)));
  if (agent.parentId === null) {
    const subs = view.agents.filter((a) => a.parentId === agent.id).length;
    kv.append(el("dt", undefined, "Subagent"), el("dd", undefined, `${subs} aktif`));
  }
  card.append(kv);

  const hist = el("ul", "hist");
  for (const item of view.feed.filter((f) => f.agentId === agent.id).slice(0, HISTORY_SHOWN)) {
    const li = el("li");
    const time = clock(item.at);
    if (time) li.append(time);
    li.append(item.text);
    hist.append(li);
  }
  card.append(hist);
  return card;
}

const FEED_EMPTY_TEXT = "Belum ada aktivitas.";

function feedCard(feed: FeedItem[]): HTMLElement {
  const card = el("section", "card");
  card.append(el("h2", undefined, "Aktivitas"));
  if (feed.length === 0) {
    card.append(el("p", "empty", FEED_EMPTY_TEXT));
    return card;
  }
  const list = el("ul", "feed");
  for (const item of feed.slice(0, FEED_SHOWN)) {
    const li = el("li");
    const time = clock(item.at);
    li.append(time ?? el("time"));
    const text = el("span");
    text.append(el("b", undefined, item.name), ` ${item.text}`);
    li.append(text);
    list.append(li);
  }
  card.append(list);
  return card;
}

// Built with DOM nodes and textContent only: server text never passes through innerHTML.
export function renderPanel(root: HTMLElement, view: PanelView): void {
  const active = root.ownerDocument.activeElement;
  const focusedId =
    active instanceof HTMLElement && root.contains(active) ? active.dataset.id : undefined;

  const roster = el("section", "card roster");
  roster.append(el("h2", undefined, "Di kantor"));
  const ordered = orderAgents(view.agents);
  if (ordered.length === 0) {
    roster.append(el("p", "empty", EMPTY_TEXT));
  } else {
    const list = el("div", "rows");
    for (const a of ordered) list.append(row(a, a.id === view.selected, view.now));
    roster.append(list);
  }

  const badge = el("a", "badge", "Made with ");
  badge.href = REPO_URL;
  badge.target = "_blank";
  badge.rel = "noopener";
  badge.append(el("b", undefined, "Ngantor"));

  root.replaceChildren(roster, detailCard(view), feedCard(view.feed), legend(), badge);

  if (focusedId !== undefined) {
    const again = [...root.querySelectorAll<HTMLElement>("button.row")].find(
      (b) => b.dataset.id === focusedId,
    );
    again?.focus();
  }
}
