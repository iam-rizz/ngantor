import type { LoginResult, login as loginFn } from "./auth";
import { mountModal } from "./modal";

const SECONDS_PER_MINUTE = 60;
const DEFAULT_LOCK_SECONDS = 60;

export interface LoginDeps {
  login: typeof loginFn;
  onSuccess(): void;
}

function errorText(r: Extract<LoginResult, { ok: false }>): string {
  switch (r.error) {
    case "bad_credentials":
      return "Nama pengguna atau kata sandi salah.";
    case "locked":
      return `Terlalu banyak percobaan. Coba lagi dalam ${Math.max(1, Math.ceil((r.retryAfterS ?? DEFAULT_LOCK_SECONDS) / SECONDS_PER_MINUTE))} menit.`;
    case "login_disabled":
      return "Login belum diatur di hub ini.";
    case "https_required":
      return "Login hanya bisa lewat HTTPS. Buka hub ini dengan https://.";
    case "network":
      return "Tidak bisa menghubungi hub. Coba lagi.";
  }
}

export function renderAuthControl(
  host: HTMLElement,
  state: { mode: "public" | "detail"; user: string | null },
): void {
  // One persistent button: replacing it on every store event would drop keyboard focus.
  let btn = host.querySelector("button");
  if (!btn) {
    btn = host.ownerDocument.createElement("button");
    btn.type = "button";
    btn.className = "btn ghost";
    btn.dataset.authControl = "";
    host.append(btn);
  }
  // The admin name is shown only in detail mode, never in the public view.
  if (state.mode === "detail" && state.user !== null) {
    btn.dataset.action = "logout";
    btn.textContent = `${state.user} (keluar)`;
  } else {
    btn.dataset.action = "login";
    btn.textContent = "Masuk";
  }
}

export function openLoginModal(doc: Document, deps: LoginDeps): void {
  if (doc.querySelector(".overlay")) return;
  const opener = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  const form = make("form", "login");
  form.setAttribute("aria-labelledby", "login-title");
  form.noValidate = true;

  const title = make("h2", undefined, "Masuk ke Ngantor");
  title.id = "login-title";
  const intro = make(
    "p",
    "login-intro",
    "Detail tugas, file, dan perintah hanya terlihat setelah masuk.",
  );

  const userLabel = make("label", undefined, "Nama pengguna");
  userLabel.htmlFor = "login-user";
  const user = make("input");
  user.id = "login-user";
  user.autocomplete = "username";
  user.autocapitalize = "none";
  user.spellcheck = false;

  const passLabel = make("label", undefined, "Kata sandi");
  passLabel.htmlFor = "login-pass";
  const pass = make("input");
  pass.id = "login-pass";
  pass.type = "password";
  pass.autocomplete = "current-password";

  const error = make("p", "login-error");
  error.setAttribute("aria-live", "polite");

  const acts = make("div", "acts");
  const cancel = make("button", "btn ghost", "Batal");
  cancel.type = "button";
  const submit = make("button", "btn", "Masuk");
  submit.type = "submit";
  acts.append(cancel, submit);

  form.append(title, intro, userLabel, user, passLabel, pass, error, acts);

  let pending = false;
  const { overlay, close, remove } = mountModal(doc, form, {
    fallbackFocus: "[data-action=login]",
    canClose: () => !pending,
  });
  cancel.addEventListener("click", close);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    pending = true;
    error.textContent = "";
    const result = await deps.login(user.value, pass.value);
    pending = false;
    if (!overlay.isConnected) return;
    if (result.ok) {
      remove();
      // The header button now reads "‹user› (keluar)" (or "Masuk" until the session lands);
      // the opener is often the locked-card button, which the re-render removes.
      const header = doc.querySelector<HTMLElement>("[data-auth-control]");
      (header ?? (opener?.isConnected ? opener : null))?.focus();
      // Last, because it may open another dialog that takes the focus.
      deps.onSuccess();
      return;
    }
    error.textContent = errorText(result);
    submit.disabled = false;
    pass.value = "";
    pass.focus();
  });

  pass.focus();
}
