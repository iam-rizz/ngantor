import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { E2E_PASSWORD, E2E_TOKEN, E2E_USER } from "./constants";

let seq = 0;
const unique = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${seq++}`;

async function ingestWithDetail(
  request: APIRequestContext,
  name: string,
  marker: string,
): Promise<void> {
  const res = await request.post("/ingest/generic", {
    headers: { authorization: `Bearer ${E2E_TOKEN}` },
    data: {
      v: 1,
      ts: new Date().toISOString(),
      agentId: name,
      kind: "activity",
      activity: "coding",
      label: { name },
      detail: { note: marker },
    },
  });
  expect(res.status()).toBe(202);
}

const authButton = (page: Page) => page.locator("#auth button");

async function signIn(page: Page, password = E2E_PASSWORD): Promise<void> {
  await authButton(page).click();
  await page.getByLabel("Nama pengguna").fill(E2E_USER);
  await page.getByLabel("Kata sandi").fill(password);
  await page.getByRole("dialog").getByRole("button", { name: "Masuk" }).click();
}

async function signOut(page: Page): Promise<void> {
  const out = page.getByRole("button", { name: `${E2E_USER} (keluar)` });
  if (await out.isVisible()) await out.click();
  await expect(authButton(page)).toHaveText("Masuk");
}

const marked = () => `LOGIN_MARKER_${Date.now().toString(36)}`;

test("login - public visitor sees the locked detail card", async ({ page, request }) => {
  const marker = marked();
  const frames: string[] = [];
  page.on("websocket", (ws) => ws.on("framereceived", (f) => frames.push(String(f.payload))));
  await page.goto("/");
  const name = unique("pub");
  await ingestWithDetail(request, name, marker);
  const row = page.getByRole("button", { name: new RegExp(name) });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByText("Detail tugas disembunyikan untuk publik.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: new RegExp(name) })).toBeVisible();

  expect(frames.some((f) => f.includes(name))).toBe(true);
  expect(frames.filter((f) => f.includes(marker))).toEqual([]);
  expect(frames.filter((f) => f.includes(`"${E2E_USER}"`))).toEqual([]);
  expect(await page.content()).not.toContain(marker);
});

test("login - wrong password shows an error", async ({ page }) => {
  await page.goto("/");
  await signIn(page, "definitely-the-wrong-password");
  await expect(page.getByText("Nama pengguna atau kata sandi salah.")).toBeVisible();
  await expect(authButton(page)).toHaveText("Masuk");
  await page.getByRole("button", { name: "Batal" }).click();
});

test("login - signing in reveals detail and feed", async ({ page, request }) => {
  const marker = marked();
  await page.goto("/");
  const name = unique("priv");
  await ingestWithDetail(request, name, marker);
  await expect(page.getByRole("button", { name: new RegExp(name) })).toBeVisible();
  try {
    await signIn(page);
    await expect(page.getByRole("button", { name: `${E2E_USER} (keluar)` })).toBeVisible();
    await page.getByRole("button", { name: new RegExp(name) }).click();
    const detail = page.locator(".card.detail");
    await expect(detail.getByText("Sekarang")).toBeVisible();
    await expect(detail).toContainText(marker);
    await expect(page.getByRole("heading", { name: "Aktivitas" })).toBeVisible();
    await expect(page.locator(".feed")).toContainText(marker);
  } finally {
    await signOut(page);
  }
});

test("login - signing in from the locked card keeps the selected agent", async ({
  page,
  request,
}) => {
  const marker = marked();
  await page.goto("/");
  const name = unique("sel");
  await ingestWithDetail(request, name, marker);
  const row = page.getByRole("button", { name: new RegExp(name) });
  await expect(row).toBeVisible();
  await row.click();
  const detail = page.locator(".card.detail");
  await expect(detail.getByText("Detail tugas disembunyikan untuk publik.")).toBeVisible();
  try {
    await detail.getByRole("button", { name: "Masuk untuk lihat" }).click();
    await page.getByLabel("Nama pengguna").fill(E2E_USER);
    await page.getByLabel("Kata sandi").fill(E2E_PASSWORD);
    await page.getByRole("dialog").getByRole("button", { name: "Masuk" }).click();
    await expect(page.getByRole("button", { name: `${E2E_USER} (keluar)` })).toBeFocused();
    // No second click: the agent picked before signing in is still the one shown.
    await expect(detail.getByRole("heading", { name })).toBeVisible();
    await expect(detail.getByText("Sekarang")).toBeVisible();
    await expect(detail).toContainText(marker);
  } finally {
    await signOut(page);
  }
});

test("login - reload keeps the session", async ({ page }) => {
  await page.goto("/");
  try {
    await signIn(page);
    await expect(page.getByRole("button", { name: `${E2E_USER} (keluar)` })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: `${E2E_USER} (keluar)` })).toBeVisible();
    await expect(page.locator("#live")).toHaveAttribute("data-state", "open");
  } finally {
    await signOut(page);
  }
});

test("login - signing out returns to public", async ({ page, request }) => {
  const marker = marked();
  await page.goto("/");
  const name = unique("out");
  await ingestWithDetail(request, name, marker);
  try {
    await signIn(page);
    await page.getByRole("button", { name: new RegExp(name) }).click();
    await expect(page.locator(".card.detail")).toContainText(marker);
  } finally {
    await signOut(page);
  }
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await expect(page.getByText("Detail tugas disembunyikan untuk publik.")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(marker);
});
