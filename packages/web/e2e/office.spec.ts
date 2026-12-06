import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type APIRequestContext, expect, test } from "@playwright/test";
import { E2E_PORT, E2E_TOKEN } from "./constants";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const HOOK = join(REPO_ROOT, "adapters/claude-code/dist/hook.mjs");
const FIXTURE = join(REPO_ROOT, "packages/core/test/fixtures/claude-code/PreToolUse-edit.json");
const HUB = `http://127.0.0.1:${E2E_PORT}`;

let seq = 0;
const unique = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${seq++}`;

async function ingest(request: APIRequestContext, body: Record<string, unknown>): Promise<number> {
  const res = await request.post("/ingest/generic", {
    headers: { authorization: `Bearer ${E2E_TOKEN}` },
    data: { v: 1, ts: new Date().toISOString(), ...body },
  });
  return res.status();
}

const codingEvent = (name: string, extra: Record<string, unknown> = {}) => ({
  agentId: name,
  kind: "activity",
  activity: "coding",
  label: { name },
  ...extra,
});

test("office - agent appears after ingest", async ({ page, request }) => {
  await page.goto("/");
  const name = unique("alice");
  expect(await ingest(request, codingEvent(name))).toBe(202);
  const row = page.getByRole("button", { name: new RegExp(name) });
  await expect(row).toBeVisible();
  await expect(row.getByText("Sedang coding")).toBeVisible();
});

test("office - public client never receives detail", async ({ page, request }) => {
  const marker = `DETAIL_MARKER_${Date.now().toString(36)}`;
  const frames: string[] = [];
  page.on("websocket", (ws) => {
    ws.on("framereceived", (f) => frames.push(String(f.payload)));
  });
  await page.goto("/");
  const name = unique("bob");
  expect(await ingest(request, codingEvent(name, { detail: { note: marker } }))).toBe(202);
  await expect(page.getByRole("button", { name: new RegExp(name) })).toBeVisible();
  // A fresh page gets a snapshot rather than a live broadcast: cover both paths.
  await page.reload();
  await expect(page.getByRole("button", { name: new RegExp(name) })).toBeVisible();

  expect(frames.some((f) => f.includes(name))).toBe(true);
  expect(frames.filter((f) => f.includes(marker))).toEqual([]);
  expect(await page.content()).not.toContain(marker);
});

test("office - reconnect banner and recovery", async ({ page, request }) => {
  // context.setOffline does not reliably tear down an already-established WebSocket in Chromium,
  // so the page's own socket is closed from the network layer with routeWebSocket instead.
  const routes: { close: () => void }[] = [];
  await page.routeWebSocket(/\/ws$/, (ws) => {
    ws.connectToServer();
    routes.push(ws);
  });
  await page.goto("/");
  await expect(page.locator("#live")).toHaveAttribute("data-state", "open");
  expect(routes).toHaveLength(1);
  const banner = page.getByRole("status").filter({ hasText: "Menyambung ulang…" });

  routes[0]?.close();
  await expect(banner).toBeVisible();

  const name = unique("carol");
  expect(await ingest(request, codingEvent(name))).toBe(202);

  await expect(banner).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("#live")).toHaveAttribute("data-state", "open");
  expect(routes.length).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole("button", { name: new RegExp(name) })).toBeVisible();
});

test("office - adapter end to end", async ({ page }) => {
  const project = unique("e2e-adapter");
  const home = mkdtempSync(join(tmpdir(), "ngantor-e2e-home-"));
  try {
    const payload = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, unknown>;
    payload.session_id = crypto.randomUUID();
    payload.cwd = `/home/user/${project}`;
    await page.goto("/");

    execFileSync("node", [HOOK], {
      input: JSON.stringify(payload),
      env: { PATH: process.env.PATH, HOME: home, NGANTOR_URL: HUB, NGANTOR_TOKEN: E2E_TOKEN },
      timeout: 10_000,
    });

    const row = page.getByRole("button", { name: new RegExp(project) });
    await expect(row).toBeVisible();
    await expect(row.getByText("Sedang coding")).toBeVisible();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("office - map 404 shows a notice and the panel still works", async ({ page, request }) => {
  await page.route("**/map/office.json", (route) => route.fulfill({ status: 404, body: "nope" }));
  await page.goto("/");
  await expect(page.getByText("Peta kantor gagal dimuat.")).toBeVisible();
  const name = unique("dave");
  expect(await ingest(request, codingEvent(name))).toBe(202);
  await expect(page.getByRole("button", { name: new RegExp(name) })).toBeVisible();
});

test("office - a new target mid-walk ends at the new target", async ({ page, request }) => {
  await page.goto("/");
  const name = unique("erin");
  const tag = page.locator("#tags .tag").filter({ hasText: name });
  // A tag outside the camera is hidden and keeps its last on-screen transform, which is stale;
  // on the 390 px viewport the final spot can be off-screen, so report that as "hidden".
  const pos = () =>
    tag.evaluate((el) =>
      (el as HTMLElement).hidden ? "hidden" : (el as HTMLElement).style.transform,
    );

  expect(await ingest(request, codingEvent(name))).toBe(202);
  await expect(tag).toBeAttached();
  // The walk from the door takes seconds; redirect while it is still under way.
  await page.waitForTimeout(400);
  expect(
    await ingest(request, {
      agentId: name,
      kind: "activity",
      activity: "research",
      label: { name },
    }),
  ).toBe(202);

  // Settled once the position stops changing.
  let last = "";
  await expect
    .poll(
      async () => {
        const cur = await pos();
        const stable = cur === last;
        last = cur;
        return stable;
      },
      { intervals: [1500], timeout: 30_000 },
    )
    .toBe(true);
  const walked = await pos();

  // A reload places the agent straight on its current spot; the walk must have ended there.
  await page.reload();
  await expect(tag).toBeAttached();
  await expect.poll(pos).toBe(walked);
});

test("office - waiting agent is listed first and counted in the title", async ({
  page,
  request,
}) => {
  await page.goto("/");
  const busy = unique("busy");
  const waiting = unique("wait");
  expect(await ingest(request, codingEvent(busy))).toBe(202);
  expect(
    await ingest(request, { agentId: waiting, kind: "waiting", label: { name: waiting } }),
  ).toBe(202);
  const first = page.locator("button.row").first();
  await expect(first).toContainText(waiting);
  await expect(first).toContainText("Menunggu kamu");
  await expect.poll(() => page.title()).toBe("(1) Ngantor");
  await expect(page.locator("#count")).toContainText("1 menunggu kamu");

  expect(await ingest(request, codingEvent(waiting))).toBe(202);
  await expect.poll(() => page.title()).toBe("Ngantor");
  await expect(page.locator("#count")).not.toContainText("menunggu kamu");
});
