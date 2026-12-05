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
    [{ ok: false, error: "network" }, "Tidak bisa menghubungi hub. Coba lagi."],
  ] as [LoginResult, string][])("shows each error message %#", async (result, text) => {
    await submitWith(async () => result);
    expect(error().textContent).toBe(text);
    expect(document.querySelector(".overlay")).not.toBeNull();
    expect(submitBtn().disabled).toBe(false);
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
