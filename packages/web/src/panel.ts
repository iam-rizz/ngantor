import type { PublicAgent, Status } from "@ngantor/core";

// TODO(Rizz): set the real repository owner before release.
export const REPO_URL = "https://github.com/iam-rizz/ngantor";

export const EMPTY_TEXT = "Kantor sepi. Belum ada agent yang bekerja.";

export const STATUS_LABEL: Record<Status, string> = {
  arrived: "Baru datang",
  coding: "Sedang coding",
  research: "Sedang riset",
  command: "Menjalankan perintah",
  meeting: "Rapat dengan asisten",
  message: "Menerima pesan",
  tool: "Memakai tool",
  active: "Aktif",
  waiting: "Menunggu kamu",
  error: "Ada masalah",
  idle: "Santai",
};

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

// The wire is untrusted: an unknown status must not become a class name or an undefined label.
export const safeStatus = (s: string): Status =>
  Object.hasOwn(STATUS_LABEL, s) ? (s as Status) : "active";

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

// Parents in desk order, each followed by its subagents; a subagent whose parent is gone stands alone.
export function orderAgents(agents: PublicAgent[]): PublicAgent[] {
  const ids = new Set(agents.map((a) => a.id));
  const isTop = (a: PublicAgent) => a.parentId === null || !ids.has(a.parentId);
  const byDesk = (a: PublicAgent, b: PublicAgent) =>
    (a.desk ?? Number.MAX_SAFE_INTEGER) - (b.desk ?? Number.MAX_SAFE_INTEGER) ||
    a.since.localeCompare(b.since) ||
    a.id.localeCompare(b.id);
  const out: PublicAgent[] = [];
  for (const parent of agents.filter(isTop).sort(byDesk)) {
    out.push(parent);
    out.push(...agents.filter((a) => a.parentId === parent.id && !isTop(a)).sort(byDesk));
  }
  return out;
}

const timeFmt = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit" });

function row(a: PublicAgent, selected: boolean): HTMLButtonElement {
  const status = safeStatus(a.status);
  const button = el("button", "row");
  button.type = "button";
  button.dataset.id = a.id;
  button.setAttribute("aria-current", String(selected));

  button.append(el("span", `dot dot-${status}`));
  const who = el("span", "who", a.name);
  const meta = [a.project, a.parentId !== null ? "asisten" : undefined].filter(Boolean).join(" · ");
  const small = el("small", undefined, meta ? `${meta} · ` : "");
  const since = new Date(a.since);
  if (!Number.isNaN(since.getTime())) {
    const time = el("time", undefined, `sejak ${timeFmt.format(since)}`);
    time.dateTime = since.toISOString();
    small.append(time);
  }
  who.append(small);
  button.append(who);
  button.append(el("i", `st st-${status}`, STATUS_LABEL[status]));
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

// Built with DOM nodes and textContent only: agent names and projects never pass through innerHTML.
export function renderPanel(
  root: HTMLElement,
  agents: PublicAgent[],
  selectedId: string | null,
): void {
  const active = root.ownerDocument.activeElement;
  const focusedId =
    active instanceof HTMLElement && root.contains(active) ? active.dataset.id : undefined;

  const roster = el("section", "card roster");
  roster.append(el("h2", undefined, "Di kantor"));
  const ordered = orderAgents(agents);
  if (ordered.length === 0) {
    roster.append(el("p", "empty", EMPTY_TEXT));
  } else {
    const list = el("div", "rows");
    for (const a of ordered) list.append(row(a, a.id === selectedId));
    roster.append(list);
  }

  const badge = el("a", "badge", "Made with ");
  badge.href = REPO_URL;
  badge.target = "_blank";
  badge.rel = "noopener";
  badge.append(el("b", undefined, "Ngantor"));

  root.replaceChildren(roster, legend(), badge);

  if (focusedId !== undefined) {
    const again = [...root.querySelectorAll<HTMLElement>("button.row")].find(
      (b) => b.dataset.id === focusedId,
    );
    again?.focus();
  }
}
