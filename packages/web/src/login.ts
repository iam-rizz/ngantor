import type { LoginResult, login as loginFn } from "./auth";

const SECONDS_PER_MINUTE = 60;
const DEFAULT_LOCK_SECONDS = 60;
const FOCUSABLE = "input, button:not([disabled])";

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

  const overlay = make("div", "overlay");
  const form = make("form", "login");
  form.setAttribute("role", "dialog");
  form.setAttribute("aria-modal", "true");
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
  overlay.append(form);
  doc.body.append(overlay);

  let pending = false;
  const close = () => {
    if (pending) return;
    overlay.remove();
    // Store events re-render the panel, so the original opener may be detached by now.
    const target = opener?.isConnected
      ? opener
      : doc.querySelector<HTMLElement>("[data-action=login]");
    target?.focus();
  };

  cancel.addEventListener("click", close);
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close();
  });
  overlay.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      // Keep focus inside the modal.
      const items = [...form.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && doc.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && doc.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    }
  });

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
      overlay.remove();
      deps.onSuccess();
      // The header button now reads "‹user› (keluar)" (or "Masuk" until the session lands);
      // the opener is often the locked-card button, which the re-render removes.
      const header = doc.querySelector<HTMLElement>("[data-auth-control]");
      (header ?? (opener?.isConnected ? opener : null))?.focus();
      return;
    }
    error.textContent = errorText(result);
    submit.disabled = false;
    pass.value = "";
    pass.focus();
  });

  pass.focus();
}
