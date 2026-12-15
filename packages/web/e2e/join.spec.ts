import { createHmac } from "node:crypto";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { E2E_PASSWORD, E2E_USER } from "./constants";

const dialog = (page: Page) => page.getByRole("dialog");
const command = (page: Page) => dialog(page).locator("[data-snippet=claude] code");

const send = (request: APIRequestContext, token: string, name: string) =>
  request.post("/ingest/claude-code", {
    headers: { authorization: `Bearer ${token}` },
    data: {
      v: 1,
      ts: new Date().toISOString(),
      source: "claude-code",
      agentId: name,
      kind: "session.start",
      label: { name },
    },
  });

test("join - a visitor reads the guide for both agents", async ({ page }, info) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Gabung" }).click();
  await expect(dialog(page).getByRole("heading", { name: "Gabung ke Ngantor" })).toBeVisible();
  const origin = new URL(page.url()).origin;
  await expect(command(page)).toHaveText(
    `npx @ngantor/claude-code install --url ${origin} --token TOKEN_KAMU`,
  );
  await expect(page.locator("#join-name")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("join-visitor.png") });

  await dialog(page).getByRole("button", { name: "Hermes" }).click();
  await page.locator("#join-host").fill("srv1");
  await expect(dialog(page).locator("[data-snippet=hermes]")).toContainText("hermes?host=srv1");
  await page.screenshot({ path: info.outputPath("join-hermes.png") });
  // Nothing in the dialog may push the page or itself sideways.
  const overflow = await dialog(page).evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // Real layout decides what Tab can reach, so the focus trap is checked here too.
  await dialog(page).getByRole("button", { name: "Claude Code" }).click();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest(".join"))).toBe(true);
  }

  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Gabung" })).toBeFocused();
});

test("join - the admin adds a machine and revokes it", async ({ page, request }, info) => {
  const machine = `mesin-${Date.now().toString(36)}`;
  await page.goto("/");
  await page.getByRole("button", { name: "Gabung" }).click();
  await dialog(page).getByRole("button", { name: "Masuk sebagai admin" }).click();
  await page.getByLabel("Nama pengguna").fill(E2E_USER);
  await page.getByLabel("Kata sandi").fill(E2E_PASSWORD);
  await dialog(page).getByRole("button", { name: "Masuk" }).click();

  // Signing in from the guide leads back to it, now with the token form, and focus follows:
  // left on the header, the next Enter would sign the admin out again.
  await expect(page.locator("#join-name")).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Tutup" })).toBeFocused();
  await page.locator("#join-name").fill(machine);
  await dialog(page).getByRole("button", { name: "Buat token" }).click();
  await expect(command(page)).toContainText("ngt_live_");
  const token = /--token (\S+)/.exec((await command(page).textContent()) ?? "")?.[1] ?? "";
  const row = dialog(page).locator(".machines li").filter({ hasText: machine });
  await expect(row).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("join-admin.png") });

  expect((await send(request, token, machine)).status()).toBe(202);
  await row.getByRole("button", { name: "Cabut" }).click();
  await page.screenshot({ path: info.outputPath("join-revoke.png") });
  await row.getByRole("button", { name: "Yakin cabut?" }).click();
  await expect(row).toHaveCount(0);
  await expect(command(page)).toContainText("TOKEN_KAMU");
  expect((await send(request, token, machine)).status()).toBe(401);

  await dialog(page).getByRole("button", { name: "Tutup" }).click();
  await expect(page.locator(".tag", { hasText: machine })).toBeVisible();
  await page.getByRole("button", { name: `${E2E_USER} (keluar)` }).click();
  await expect(page.locator("#auth button")).toHaveText("Masuk");
});

test("join - the admin adds a Hermes machine with its own secret", async ({
  page,
  request,
}, info) => {
  const machine = `srv-${Date.now().toString(36)}`;
  await page.goto("/");
  await page.getByRole("button", { name: "Gabung" }).click();
  await dialog(page).getByRole("button", { name: "Hermes" }).click();
  await dialog(page).getByRole("button", { name: "Masuk sebagai admin" }).click();
  await page.getByLabel("Nama pengguna").fill(E2E_USER);
  await page.getByLabel("Kata sandi").fill(E2E_PASSWORD);
  await dialog(page).getByRole("button", { name: "Masuk" }).click();

  // Back on the tab the admin came from.
  await expect(dialog(page).getByRole("button", { name: "Buat secret" })).toBeVisible();
  await page.locator("#join-host").fill(machine);
  await dialog(page).getByRole("button", { name: "Buat secret" }).click();
  const line = dialog(page).locator("[data-snippet=secret] code");
  await expect(line).toContainText("ngt_hermes_");
  const secret = ((await line.textContent()) ?? "").split("=")[1] ?? "";
  const config = (await dialog(page).locator("[data-snippet=hermes] code").textContent()) ?? "";
  const url = /url: (\S+)/.exec(config)?.[1] ?? "";
  expect(url).toContain("/ingest/hermes?machine=");
  await page.screenshot({ path: info.outputPath("join-hermes-admin.png") });
  const overflow = await dialog(page).evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  const deliver = async () => {
    const body = JSON.stringify({
      hook_event_name: "pre_llm_call",
      timestamp: new Date().toISOString(),
      profile: "default",
      cwd: "/srv/app",
    });
    const mac = createHmac("sha256", secret).update(body).digest("hex");
    const res = await request.post(url, {
      headers: { "content-type": "application/json", "x-hermes-signature-256": `sha256=${mac}` },
      data: Buffer.from(body),
    });
    return res.status();
  };
  expect(await deliver()).toBe(202);
  const row = dialog(page).locator(".machines li").filter({ hasText: machine });
  await row.getByRole("button", { name: "Cabut" }).click();
  await row.getByRole("button", { name: "Yakin cabut?" }).click();
  await expect(row).toHaveCount(0);
  expect(await deliver()).toBe(401);
  await dialog(page).getByRole("button", { name: "Tutup" }).click();
  await expect(page.locator(".tag", { hasText: machine })).toBeVisible();
});
