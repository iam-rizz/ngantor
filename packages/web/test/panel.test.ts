import type { PublicAgent } from "@ngantor/core";
import { beforeEach, describe, expect, it } from "vitest";
import { EMPTY_TEXT, REPO_URL, renderPanel, STATUS_LABEL } from "../src/panel";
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
    renderPanel(root, [agent({ status: "research", spot: "shelf" })], null);
    const row = rows()[0];
    expect(row.textContent).toContain("Claude");
    expect(row.textContent).toContain("ngantor");
    expect(row.querySelector(".st")?.textContent).toBe("Sedang riset");
  });

  it("waiting agent shows text badge, not color only", () => {
    renderPanel(root, [agent({ status: "waiting" })], null);
    const badge = rows()[0].querySelector(".st");
    expect(badge?.textContent).toBe("Menunggu kamu");
    expect(badge?.classList.contains("st-waiting")).toBe(true);
    expect(rows()[0].querySelector(".dot")).not.toBeNull();
  });

  it("items are at least 44px tall", () => {
    renderPanel(root, [agent()], null);
    expect(rows()[0].classList.contains("row")).toBe(true);
    const rule = css.match(/(^|\})\s*\.row\s*\{([^}]*)\}/);
    expect(rule?.[2]).toMatch(/min-height:\s*44px/);
  });

  it("badge links to repo", () => {
    renderPanel(root, [], null);
    const a = root.querySelector<HTMLAnchorElement>("a.badge");
    expect(a?.textContent).toBe("Made with Ngantor");
    expect(a?.getAttribute("href")).toBe(REPO_URL);
    expect(REPO_URL).toMatch(/^https:\/\/github\.com\/iam-rizz\/ngantor$/);
  });

  it("shows the empty state when no agent is in the office", () => {
    renderPanel(root, [], null);
    expect(rows()).toHaveLength(0);
    expect(root.textContent).toContain(EMPTY_TEXT);
    expect(EMPTY_TEXT).toBe("Kantor sepi. Belum ada agent yang bekerja.");
  });

  it("renders the legend", () => {
    renderPanel(root, [], null);
    const legend = [...root.querySelectorAll("h2")].find((h) => h.textContent === "Arti gerakan");
    expect(legend).toBeDefined();
    expect(root.querySelectorAll(".legend li").length).toBeGreaterThanOrEqual(8);
  });

  it("marks the selected agent and lists subagents after their parent", () => {
    renderPanel(
      root,
      [
        agent({ id: "s", parentId: "p", name: "Asisten", desk: null, spot: "meeting" }),
        agent({ id: "q", desk: 1 }),
        agent({ id: "p", desk: 0, status: "meeting", spot: "meeting" }),
      ],
      "s",
    );
    expect(rows().map((r) => r.dataset.id)).toEqual(["p", "s", "q"]);
    expect(rows().map((r) => r.getAttribute("aria-current"))).toEqual(["false", "true", "false"]);
  });

  it("escapes agent names and projects", () => {
    renderPanel(root, [agent({ name: "<img src=x onerror=alert(1)>", project: "<b>x</b>" })], null);
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector(".row b")).toBeNull();
    expect(rows()[0].textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("panel output never contains a detail section", () => {
    const leaky = { ...agent(), detail: { tool: "Bash", command: "SECRET-MARKER" } };
    renderPanel(root, [leaky as PublicAgent], "a");
    expect(root.innerHTML).not.toContain("SECRET-MARKER");
    expect(root.querySelector(".detail, [data-detail]")).toBeNull();
    expect(root.textContent).not.toMatch(/Detail/);
  });

  it("keeps focus on the same agent across re-renders", () => {
    renderPanel(root, [agent({ id: "a" }), agent({ id: "b", desk: 1 })], null);
    rows()[1].focus();
    renderPanel(root, [agent({ id: "a" }), agent({ id: "b", desk: 1, status: "error" })], null);
    expect(document.activeElement).toBe(rows()[1]);
  });
});
