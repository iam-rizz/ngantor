import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LoginResult } from "../src/auth";
import { openLoginModal, renderAuthControl } from "../src/login";

type LoginFn = (u: string, p: string) => Promise<LoginResult>;

let opener: HTMLButtonElement;
beforeEach(() => {
  document.body.innerHTML = "";
  opener = document.createElement("button");
  opener.textContent = "Masuk";
  document.body.append(opener);
  opener.focus();
});

const field = (id: string) =>
  document.querySelector<HTMLInputElement>(`#${id}`) as HTMLInputElement;
const submitBtn = () =>
  document.querySelector<HTMLButtonElement>(".login button[type=submit]") as HTMLButtonElement;
const error = () => document.querySelector(".login [aria-live]") as HTMLElement;
const flush = () => new Promise((r) => setTimeout(r, 0));

function open(login: LoginFn, onSuccess = vi.fn()) {
  openLoginModal(document, { login: login as never, onSuccess });
  return onSuccess;
}

async function submitWith(login: LoginFn) {
  open(login);
  field("login-user").value = "rizz";
  field("login-pass").value = "pw";
  submitBtn().click();
  await flush();
}

describe("openLoginModal", () => {
  it("is an accessible dialog with labelled fields and focuses the password field", () => {
    open(vi.fn());
    const dlg = document.querySelector(".login");
    expect(dlg?.getAttribute("role")).toBe("dialog");
    expect(dlg?.getAttribute("aria-modal")).toBe("true");
    expect(dlg?.getAttribute("aria-labelledby")).toBeTruthy();
    expect(dlg?.textContent).toContain("Masuk ke Ngantor");
    expect(dlg?.textContent).toContain(
      "Detail tugas, file, dan perintah hanya terlihat setelah masuk.",
    );
    expect(document.querySelector('label[for="login-user"]')?.textContent).toBe("Nama pengguna");
    expect(document.querySelector('label[for="login-pass"]')?.textContent).toBe("Kata sandi");
    expect(field("login-pass").type).toBe("password");
    expect(document.activeElement).toBe(field("login-pass"));
    expect(error().getAttribute("aria-live")).toBe("polite");
  });

  it("submits username and password", async () => {
    const login = vi.fn<LoginFn>().mockResolvedValue({ ok: true });
    const onSuccess = open(login);
    field("login-user").value = "rizz";
    field("login-pass").value = "secret";
    submitBtn().click();
    await flush();
    expect(login).toHaveBeenCalledWith("rizz", "secret");
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".overlay")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it.each([
    [{ ok: false, error: "bad_credentials" }, "Nama pengguna atau kata sandi salah."],
    [
      { ok: false, error: "locked", retryAfterS: 601 },
      "Terlalu banyak percobaan. Coba lagi dalam 11 menit.",
    ],
    [
      { ok: false, error: "locked", retryAfterS: 0 },
      "Terlalu banyak percobaan. Coba lagi dalam 1 menit.",
    ],
    [{ ok: false, error: "network" }, "Tidak bisa menghubungi hub. Coba lagi."],
  ] as [LoginResult, string][])("shows each error message %#", async (result, text) => {
    await submitWith(async () => result);
    expect(error().textContent).toBe(text);
    expect(document.querySelector(".overlay")).not.toBeNull();
    expect(submitBtn().disabled).toBe(false);
  });

  it("shows the https message", async () => {
    await submitWith(async () => ({ ok: false, error: "https_required" }));
    expect(error().textContent).toBe("Login hanya bisa lewat HTTPS. Buka hub ini dengan https://.");
  });

  it("shows login_disabled message", async () => {
    await submitWith(async () => ({ ok: false, error: "login_disabled" }));
    expect(error().textContent).toBe("Login belum diatur di hub ini.");
  });

  it("Escape and Batal close the modal", () => {
    open(vi.fn());
    field("login-pass").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(document.querySelector(".overlay")).toBeNull();
    expect(document.activeElement).toBe(opener);

    open(vi.fn());
    const cancel = [...document.querySelectorAll<HTMLButtonElement>(".login button")].find(
      (b) => b.textContent === "Batal",
    );
    cancel?.click();
    expect(document.querySelector(".overlay")).toBeNull();
  });

  it("submit button is disabled while waiting", async () => {
    let resolve: (r: LoginResult) => void = () => {};
    const login = vi.fn<LoginFn>(() => new Promise((r) => (resolve = r)));
    open(login);
    submitBtn().click();
    expect(submitBtn().disabled).toBe(true);
    resolve({ ok: false, error: "network" });
    await flush();
    expect(submitBtn().disabled).toBe(false);
  });

  it("does not open twice", () => {
    open(vi.fn());
    open(vi.fn());
    expect(document.querySelectorAll(".overlay")).toHaveLength(1);
  });
});

describe("renderAuthControl", () => {
  it("shows Masuk in public mode and never a user name", () => {
    const host = document.createElement("div");
    renderAuthControl(host, { mode: "public", user: "rizz" });
    expect(host.textContent).toBe("Masuk");
    expect(host.querySelector("button")?.dataset.action).toBe("login");
  });

  it("shows the user with keluar in detail mode", () => {
    const host = document.createElement("div");
    renderAuthControl(host, { mode: "detail", user: "rizz" });
    expect(host.textContent).toBe("rizz (keluar)");
    expect(host.querySelector("button")?.dataset.action).toBe("logout");
  });

  it("renders the user name as text", () => {
    const host = document.createElement("div");
    renderAuthControl(host, { mode: "detail", user: "<img src=x>" });
    expect(host.querySelector("img")).toBeNull();
  });
});

describe("focus handling", () => {
  it("returns focus to the Masuk button after the panel re-rendered it away", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const lock = document.createElement("button");
    lock.dataset.action = "login";
    document.body.append(lock);
    lock.focus();
    open(vi.fn());
    // Simulate a store event replacing the locked-card button while the modal is open.
    const fresh = document.createElement("button");
    fresh.dataset.action = "login";
    fresh.textContent = "Masuk untuk lihat";
    lock.replaceWith(fresh);
    field("login-pass").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(document.activeElement).toBe(fresh);
  });

  it("moves focus to the header auth button after a successful login", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    renderAuthControl(host, { mode: "public", user: null });
    const lock = document.createElement("button");
    lock.dataset.action = "login";
    document.body.append(lock);
    lock.focus();
    const onSuccess = vi.fn(() => {
      lock.remove();
      renderAuthControl(host, { mode: "detail", user: "rizz" });
    });
    open(vi.fn<LoginFn>().mockResolvedValue({ ok: true }), onSuccess);
    field("login-user").value = "rizz";
    field("login-pass").value = "pw";
    submitBtn().click();
    await flush();
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".overlay")).toBeNull();
    expect(document.activeElement).toBe(host.querySelector("button"));
    expect(document.activeElement?.textContent).toBe("rizz (keluar)");
  });

  it("keeps focus on the header button across re-renders", () => {
    const host = document.createElement("div");
    document.body.append(host);
    renderAuthControl(host, { mode: "public", user: null });
    host.querySelector("button")?.focus();
    renderAuthControl(host, { mode: "public", user: null });
    expect(document.activeElement).toBe(host.querySelector("button"));
    renderAuthControl(host, { mode: "detail", user: "rizz" });
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(document.activeElement).toBe(host.querySelector("button"));
    expect(host.textContent).toBe("rizz (keluar)");
  });

  it("ignores Escape, overlay click and Batal while a login is in flight", async () => {
    let resolve: (r: LoginResult) => void = () => {};
    open(vi.fn<LoginFn>(() => new Promise((r) => (resolve = r))));
    submitBtn().click();
    field("login-pass").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    document
      .querySelector(".overlay")
      ?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    for (const b of document.querySelectorAll<HTMLButtonElement>(".login button")) {
      if (b.textContent === "Batal") b.click();
    }
    expect(document.querySelector(".overlay")).not.toBeNull();
    resolve({ ok: false, error: "network" });
    await flush();
    expect(document.querySelector(".overlay")).not.toBeNull();
  });
});
