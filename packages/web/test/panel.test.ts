import type { DetailAgent, PublicAgent } from "@ngantor/core";
import { beforeEach, describe, expect, it } from "vitest";
import { EMPTY_TEXT, type PanelView, REPO_URL, renderPanel, STATUS_LABEL } from "../src/panel";
import type { FeedItem } from "../src/store";
import css from "../src/style.css?raw";

const agent = (over: Partial<PublicAgent> = {}): PublicAgent => ({
  id: "a",
  parentId: null,
  name: "Claude",
  project: "ngantor",
  status: "coding",
  spot: "desk",
  desk: 0,
  since: "2026-12-05T00:00:00.000Z",
  ...over,
});

const detailAgent = (over: Partial<DetailAgent> = {}): DetailAgent => ({
  ...agent(),
  source: "claude-code",
  detail: { tool: "Bash", target: "npm test" },
  ...over,
});

const feedItem = (over: Partial<FeedItem> = {}): FeedItem => ({
  at: "2026-12-05T01:02:00.000Z",
  agentId: "a",
  name: "Claude",
  text: "Edit src/a.ts",
  ...over,
});

const view = (over: Partial<PanelView> = {}): PanelView => ({
  agents: [],
  selected: null,
  mode: "public",
  feed: [],
  now: Date.parse("2026-12-05T01:00:00.000Z"),
  ...over,
});

let root: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = "";
  root = document.createElement("div");
  document.body.append(root);
});

const rows = () => [...root.querySelectorAll<HTMLButtonElement>("button.row")];

describe("renderPanel", () => {
  it("maps every status to its Indonesian label", () => {
    expect(STATUS_LABEL).toEqual({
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
    });
  });

  it("panel shows Indonesian status label", () => {
    renderPanel(
      root,
      view({ agents: [agent({ status: "research", spot: "shelf" })], selected: null }),
    );
    const row = rows()[0];
    expect(row.textContent).toContain("Claude");
    expect(row.textContent).toContain("ngantor");
    expect(row.querySelector(".st")?.textContent).toBe("Sedang riset");
  });

  it("waiting agent shows text badge, not color only", () => {
    const now = Date.parse("2026-12-05T00:05:10.000Z");
    renderPanel(root, view({ now, agents: [agent({ status: "waiting" })], selected: null }));
    const badge = rows()[0].querySelector(".st");
    expect(badge?.textContent).toBe("Menunggu kamu · 5 mnt");
    expect(badge?.classList.contains("st-waiting")).toBe(true);
    expect(rows()[0].querySelector(".dot")).not.toBeNull();
  });

  it("items are at least 44px tall", () => {
    renderPanel(root, view({ agents: [agent()], selected: null }));
    expect(rows()[0].classList.contains("row")).toBe(true);
    const rule = css.match(/(^|\})\s*\.row\s*\{([^}]*)\}/);
    expect(rule?.[2]).toMatch(/min-height:\s*44px/);
  });

  it("badge links to repo", () => {
    renderPanel(root, view({ agents: [], selected: null }));
    const a = root.querySelector<HTMLAnchorElement>("a.badge");
    expect(a?.textContent).toBe("Made with Ngantor");
    expect(a?.getAttribute("href")).toBe(REPO_URL);
    expect(REPO_URL).toMatch(/^https:\/\/github\.com\/iam-rizz\/ngantor$/);
  });

  it("shows the empty state when no agent is in the office", () => {
    renderPanel(root, view({ agents: [], selected: null }));
    expect(rows()).toHaveLength(0);
    expect(root.textContent).toContain(EMPTY_TEXT);
    expect(EMPTY_TEXT).toBe("Kantor sepi. Belum ada agent yang bekerja.");
  });

  it("renders the legend", () => {
    renderPanel(root, view({ agents: [], selected: null }));
    const legend = [...root.querySelectorAll("h2")].find((h) => h.textContent === "Arti gerakan");
    expect(legend).toBeDefined();
    expect(root.querySelectorAll(".legend li").length).toBeGreaterThanOrEqual(8);
  });

  it("marks the selected agent and lists subagents after their parent", () => {
    renderPanel(
      root,
      view({
        agents: [
          agent({ id: "s", parentId: "p", name: "Asisten", desk: null, spot: "meeting" }),
          agent({ id: "q", desk: 1 }),
          agent({ id: "p", desk: 0, status: "meeting", spot: "meeting" }),
        ],
        selected: "s",
      }),
    );
    expect(rows().map((r) => r.dataset.id)).toEqual(["p", "s", "q"]);
    expect(rows().map((r) => r.getAttribute("aria-current"))).toEqual(["false", "true", "false"]);
  });

  it("escapes agent names and projects", () => {
    renderPanel(
      root,
      view({
        agents: [agent({ name: "<img src=x onerror=alert(1)>", project: "<b>x</b>" })],
        selected: null,
      }),
    );
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector(".row b")).toBeNull();
    expect(rows()[0].textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("panel output never contains a detail section", () => {
    const leaky = { ...agent(), detail: { tool: "Bash", command: "SECRET-MARKER" } };
    renderPanel(root, view({ agents: [leaky as PublicAgent], selected: "a" }));
    expect(root.innerHTML).not.toContain("SECRET-MARKER");
    expect(root.querySelector(".kv, .hist")).toBeNull();
  });

  it("keeps focus on the same agent across re-renders", () => {
    renderPanel(
      root,
      view({ agents: [agent({ id: "a" }), agent({ id: "b", desk: 1 })], selected: null }),
    );
    rows()[1]?.focus();
    renderPanel(
      root,
      view({
        agents: [agent({ id: "a" }), agent({ id: "b", desk: 1, status: "error" })],
        selected: null,
      }),
    );
    // The error row now sorts first, so the focus must follow the agent, not the index.
    expect(document.activeElement).toBe(rows().find((r) => r.dataset.id === "b"));
  });

  it("shows the locked card in public mode", () => {
    renderPanel(root, view({ agents: [agent()], selected: "a" }));
    const card = root.querySelector(".detail");
    expect(card?.querySelector(".lock")?.textContent).toContain(
      "Detail tugas disembunyikan untuk publik.",
    );
    const btn = card?.querySelector<HTMLButtonElement>(".lock button");
    expect(btn?.textContent).toBe("Masuk untuk lihat");
    expect(btn?.dataset.action).toBe("login");
    expect(card?.querySelector(".kv")).toBeNull();
  });

  it("shows the hint when nothing is selected", () => {
    renderPanel(root, view({ agents: [agent()] }));
    const card = root.querySelector(".detail");
    expect(card?.querySelector("h2")?.textContent).toBe("Detail");
    expect(card?.textContent).toContain(
      "Ketuk karakter di kantor atau nama di daftar untuk melihat apa yang sedang dikerjakan.",
    );
  });

  it("orders cards: roster, detail, activity, legend", () => {
    renderPanel(root, view({ agents: [agent()] }));
    const titles = [...root.querySelectorAll("section > h2")].map((h) => h.textContent);
    expect(titles).toEqual(["Di kantor", "Detail", "Aktivitas", "Arti gerakan"]);
  });

  it("shows a muted empty line in the activity card when the feed is empty", () => {
    renderPanel(root, view({ agents: [agent()], feed: [] }));
    const card = [...root.querySelectorAll("section")].find(
      (c) => c.querySelector("h2")?.textContent === "Aktivitas",
    );
    const empty = card?.querySelector("p.empty");
    expect(empty?.textContent).toBe("Belum ada aktivitas.");
    expect(card?.querySelector("ul.feed")).toBeNull();
  });

  it("drops the empty line once the feed has items", () => {
    renderPanel(root, view({ agents: [agent()], feed: [feedItem({ text: "npm test" })] }));
    const card = [...root.querySelectorAll("section")].find(
      (c) => c.querySelector("h2")?.textContent === "Aktivitas",
    );
    expect(card?.querySelector("p.empty")).toBeNull();
    expect(card?.querySelectorAll("ul.feed li")).toHaveLength(1);
  });

  it("shows Sekarang, Sumber and history in detail mode", () => {
    const feed = [
      feedItem({ text: "npm test" }),
      feedItem({ agentId: "other", text: "other agent" }),
      feedItem({ text: "Edit a.ts" }),
    ];
    renderPanel(root, view({ agents: [detailAgent()], selected: "a", mode: "detail", feed }));
    const card = root.querySelector(".detail");
    const kv = card?.querySelector(".kv")?.textContent ?? "";
    expect(kv).toContain("Sekarang");
    expect(kv).toContain("Bash npm test");
    expect(kv).toContain("Sumber");
    expect(kv).toContain("Claude Code · hooks");
    expect(card?.querySelector(".lock")).toBeNull();
    const hist = [...(card?.querySelectorAll(".hist li") ?? [])].map((li) => li.textContent);
    expect(hist).toHaveLength(2);
    expect(hist[0]).toContain("npm test");
    expect(hist.join()).not.toContain("other agent");
  });

  it("shows a dash when there is no current detail and caps history at 5", () => {
    const feed = Array.from({ length: 8 }, (_, i) => feedItem({ text: `item ${i}` }));
    renderPanel(
      root,
      view({
        agents: [detailAgent({ detail: undefined })],
        selected: "a",
        mode: "detail",
        feed,
      }),
    );
    expect(root.querySelector(".kv dd")?.textContent).toBe("—");
    expect(root.querySelectorAll(".detail .hist li")).toHaveLength(5);
  });

  it("shows subagent count for parents", () => {
    const agents = [
      detailAgent({ id: "p" }),
      detailAgent({ id: "s1", parentId: "p", desk: null }),
      detailAgent({ id: "s2", parentId: "p", desk: null }),
    ];
    renderPanel(root, view({ agents, selected: "p", mode: "detail" }));
    expect(root.querySelector(".detail .kv")?.textContent).toContain("2 aktif");
    renderPanel(root, view({ agents, selected: "s1", mode: "detail" }));
    const kv = root.querySelector(".detail .kv")?.textContent ?? "";
    expect(kv).not.toContain("aktif");
    expect(kv).toContain("Subagent dari Claude");
  });

  it("feed shows at most 14 items", () => {
    const feed = Array.from({ length: 30 }, (_, i) => feedItem({ text: `item ${i}` }));
    renderPanel(root, view({ agents: [agent()], feed }));
    expect(root.querySelectorAll(".feed li")).toHaveLength(14);
    expect(root.querySelector(".feed li")?.textContent).toContain("item 0");
  });

  it("renders detail text without interpreting HTML", () => {
    const evil = "<img src=x onerror=alert(1)>";
    renderPanel(
      root,
      view({
        agents: [detailAgent({ detail: { tool: "Bash", target: evil } })],
        selected: "a",
        mode: "detail",
        feed: [feedItem({ text: evil, name: evil })],
      }),
    );
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector(".kv")?.textContent).toContain(evil);
    expect(root.querySelector(".feed")?.textContent).toContain(evil);
  });

  it("never renders detail for a full DetailAgent in public mode", () => {
    const full = detailAgent({ detail: { tool: "Bash", target: "SECRET-MARKER" } });
    renderPanel(
      root,
      view({
        agents: [full],
        selected: "a",
        mode: "public",
        feed: [feedItem({ text: "sedang coding" })],
      }),
    );
    expect(root.querySelector(".kv")).toBeNull();
    expect(root.querySelector(".hist")).toBeNull();
    expect(root.querySelector(".lock")).not.toBeNull();
    expect(root.textContent).not.toContain("SECRET-MARKER");
    expect(root.innerHTML).not.toContain("SECRET-MARKER");
  });

  it("renders only FeedItem text in the feed, not agent detail", () => {
    const full = detailAgent({ detail: { tool: "Bash", target: "SECRET-MARKER" } });
    renderPanel(
      root,
      view({ agents: [full], mode: "public", feed: [feedItem({ text: "sedang coding" })] }),
    );
    expect(root.querySelector(".feed")?.textContent).toContain("sedang coding");
    expect(root.querySelector(".feed")?.textContent).not.toContain("SECRET-MARKER");
  });
});

describe("waiting agents", () => {
  const ids = () => rows().map((r) => r.dataset.id);

  it("waiting agents come first, oldest wait first, then error, then desk order", () => {
    renderPanel(
      root,
      view({
        agents: [
          agent({ id: "d0", desk: 0 }),
          agent({ id: "err", desk: 1, status: "error" }),
          agent({ id: "w-new", desk: 2, status: "waiting", since: "2026-12-05T00:10:00.000Z" }),
          agent({ id: "w-old", desk: 3, status: "waiting", since: "2026-12-05T00:05:00.000Z" }),
          agent({ id: "d4", desk: 4 }),
        ],
      }),
    );
    expect(ids()).toEqual(["w-old", "w-new", "err", "d0", "d4"]);
  });

  it("keeps a waiting subagent under its parent and sorts the group by its most urgent member", () => {
    renderPanel(
      root,
      view({
        agents: [
          agent({ id: "p0", desk: 0 }),
          agent({ id: "p1", desk: 1 }),
          agent({ id: "s1", parentId: "p1", desk: null, status: "waiting" }),
          agent({ id: "s0", parentId: "p0", desk: null }),
        ],
      }),
    );
    expect(ids()).toEqual(["p1", "s1", "p0", "s0"]);
  });

  it("waiting row shows the duration label", () => {
    const now = Date.parse("2026-12-05T00:03:30.000Z");
    renderPanel(
      root,
      view({
        now,
        agents: [agent({ id: "w", status: "waiting" }), agent({ id: "c", desk: 1 })],
      }),
    );
    const [waiting, coding] = rows();
    expect(waiting?.classList.contains("row-waiting")).toBe(true);
    expect(waiting?.textContent).toContain("Menunggu kamu · 3 mnt");
    expect(coding?.classList.contains("row-waiting")).toBe(false);
    expect(coding?.textContent).toContain("Sedang coding");
  });

  it("waiting row drops the since time but keeps project and asisten", () => {
    renderPanel(
      root,
      view({
        agents: [
          agent({ id: "p", status: "coding" }),
          agent({ id: "w", parentId: "p", desk: null, status: "waiting" }),
        ],
      }),
    );
    const waiting = rows().find((r) => r.dataset.id === "w");
    expect(waiting?.querySelector("time")).toBeNull();
    expect(waiting?.querySelector("small")?.textContent).toContain("ngantor · asisten");
    expect(
      rows()
        .find((r) => r.dataset.id === "p")
        ?.querySelector("time"),
    ).not.toBeNull();
  });
});
