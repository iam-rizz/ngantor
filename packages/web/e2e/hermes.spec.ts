import { createHmac } from "node:crypto";
import { expect, test } from "@playwright/test";
import { E2E_HERMES_SECRET } from "./constants";

// A non-default profile, so the check below can prove it never reaches a public id.
const PROFILE = "e2e-acme-client";

// Strips every agent `name`: this hub runs with NGANTOR_PUBLIC_LABELS=project, where the public name
// "Hermes · <profile>" is by design. Generic mode, which hides it, is covered in core redact tests.
const withoutNames = (frame: string) =>
  JSON.stringify(JSON.parse(frame), (key, value) => (key === "name" ? undefined : value));

test("office - hermes agent appears from a signed webhook", async ({ page, request }) => {
  const frames: string[] = [];
  page.on("websocket", (ws) => {
    ws.on("framereceived", (f) => frames.push(String(f.payload)));
  });
  await page.goto("/");

  const body = JSON.stringify({
    hook_event_name: "pre_tool_call",
    profile: PROFILE,
    tool_name: "terminal",
    tool_input: { command: "ls" },
    session_id: "s1",
    cwd: "/home/u/proj",
    extra: {},
    delivery_id: "d1",
    timestamp: new Date().toISOString(),
  });
  const signature = `sha256=${createHmac("sha256", E2E_HERMES_SECRET).update(body).digest("hex")}`;
  const res = await request.post("/ingest/hermes", {
    headers: { "content-type": "application/json", "x-hermes-signature-256": signature },
    data: body,
  });
  expect(res.status()).toBe(202);

  const row = page.getByRole("button", { name: /Hermes/ });
  await expect(row).toBeVisible();
  await expect(row.getByText("Menjalankan perintah")).toBeVisible();

  expect(frames.some((f) => f.includes("Hermes"))).toBe(true);
  for (const f of frames) {
    expect(f).not.toContain('"detail"');
    expect(f).not.toContain('"event":');
    expect(f).not.toContain('"tool":"terminal"');
    expect(withoutNames(f)).not.toContain(PROFILE);
  }
});
