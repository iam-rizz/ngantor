import { mountModal } from "./modal";
import type { createToken, listTokens, revokeToken, TokenError, TokenInfo } from "./tokens";

const TOKEN_PLACEHOLDER = "TOKEN_KAMU";
const HOST_PLACEHOLDER = "NAMA_MESIN";
// Same rule as isHermesHost in packages/core; the hub answers 400 invalid_host otherwise.
const HERMES_HOST = /^[a-z0-9-]{1,24}$/;
const MAX_NAME_CHARS = 40;
const COPIED_MS = 2000;

const COPY_LABEL = "Salin";
const REVOKE_LABEL = "Cabut";

const ERROR_TEXT: Record<TokenError, string> = {
  unauthorized: "Sesi berakhir. Masuk lagi untuk mengelola mesin.",
  name_taken: "Nama itu sudah dipakai. Pilih nama lain.",
  token_limit: "Batas 50 mesin sudah tercapai. Cabut yang tidak dipakai dulu.",
  invalid: "Nama tidak bisa dipakai. Pakai 1 sampai 40 karakter biasa.",
  not_found: "Token itu sudah tidak ada.",
  network: "Tidak bisa menghubungi hub. Coba lagi.",
};

const LOST_REPLY_TEXT =
  "Tidak bisa menghubungi hub. Periksa daftar mesin di bawah sebelum mencoba lagi, karena token mungkin sudah terbuat.";

// Same rule as the installer in adapters/claude-code: plain http only for the local machine.
const installable = (origin: string): boolean => {
  const { protocol, hostname } = new URL(origin);
  return protocol === "https:" || ["localhost", "127.0.0.1"].includes(hostname);
};

export type Mode = "public" | "detail";

export interface JoinDeps {
  origin: string;
  officeName: string;
  mode: Mode;
  listTokens: () => ReturnType<typeof listTokens>;
  createToken: (name: string) => ReturnType<typeof createToken>;
  revokeToken: (id: string) => ReturnType<typeof revokeToken>;
  copy(text: string): Promise<boolean>;
  onLogin(): void;
}

export interface JoinModal {
  setMode(mode: Mode): void;
}

// One line with nothing to expand, so it runs unchanged in bash, zsh and fish.
export const claudeCommand = (origin: string, token: string): string =>
  `npx @ngantor/claude-code install --url ${origin} --token ${token}`;

// Kept equal to adapters/hermes/config.example.yaml by a test.
export const hermesConfig = (origin: string, host: string): string =>
  `hooks:
  outbound:
    - name: ngantor
      url: ${origin}/ingest/hermes?host=${host}
      secret_env: NGANTOR_HERMES_SECRET
      timeout: 5
      events:
        - on_session_start
        - on_session_end
        - pre_llm_call
        - pre_tool_call
        - subagent_start
        - subagent_stop
        - pre_approval_request
        - post_approval_response
        - on_human_input_request
        - on_human_input_resolved
        - api_request_error`;

export function openJoinModal(doc: Document, deps: JoinDeps): JoinModal | null {
  if (doc.querySelector(".overlay")) return null;

  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const button = (text: string, cls = "btn ghost") => {
    const b = make("button", cls, text);
    b.type = "button";
    return b;
  };
  const step = (title: string, ...content: (Node | string)[]) => {
    const li = make("li");
    li.append(make("b", undefined, title), ...content);
    return li;
  };
  const field = (id: string, label: string) => {
    const l = make("label", undefined, label);
    l.htmlFor = id;
    const input = make("input");
    input.id = id;
    input.autocomplete = "off";
    input.autocapitalize = "none";
    input.spellcheck = false;
    return { label: l, input };
  };
  // A code block with its own copy button.
  const snippet = (kind: string, text: string) => {
    const box = make("div", "snippet");
    box.dataset.snippet = kind;
    const code = make("code", undefined, text);
    const pre = make("pre");
    pre.append(code);
    const copy = button(COPY_LABEL);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reset = () => {
      clearTimeout(timer);
      copy.textContent = COPY_LABEL;
    };
    copy.addEventListener("click", async () => {
      const ok = await deps.copy(code.textContent ?? "");
      reset();
      if (ok) {
        copy.textContent = "Tersalin";
        timer = setTimeout(reset, COPIED_MS);
        return;
      }
      // No clipboard access (plain http on a LAN): select the text so one key press copies it.
      doc.getSelection()?.selectAllChildren(code);
      copy.textContent = "Tekan Ctrl+C";
    });
    box.append(pre, copy);
    const set = (next: string) => {
      code.textContent = next;
      reset();
    };
    return { box, copy, set };
  };

  let mode = deps.mode;
  // The last mode the page reported, which lags behind `mode` after a 401.
  let reported = deps.mode;
  let shown: TokenInfo | null = null;
  let creating = false;

  const dialog = make("div", "join");
  dialog.setAttribute("aria-labelledby", "join-title");
  const title = make("h2", undefined, `Gabung ke ${deps.officeName}`);
  title.id = "join-title";
  const closeBtn = button("Tutup");
  const head = make("div", "join-head");
  head.append(title, closeBtn);
  const intro = make(
    "p",
    "join-intro",
    "Hubungkan agent di komputermu supaya muncul di kantor ini.",
  );

  const tabs = make("div", "join-tabs");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Jenis agent");
  const claudeTab = button("Claude Code");
  const hermesTab = button("Hermes");
  tabs.append(claudeTab, hermesTab);

  // Claude Code
  const command = snippet("claude", claudeCommand(deps.origin, TOKEN_PLACEHOLDER));
  const tokenArea = make("div", "join-token");
  const status = make("p", "join-status");
  status.setAttribute("aria-live", "polite");
  const claudeSteps = make("ol", "steps");
  claudeSteps.append(
    step(
      "Siapkan komputer",
      make("p", undefined, "Butuh Claude Code dan Node.js 22 ke atas. Di Windows, pakai WSL."),
    ),
    step("Dapatkan token", tokenArea, status),
    step(
      "Pasang hook",
      make("p", undefined, "Jalankan di terminal komputer itu:"),
      command.box,
      ...(installable(deps.origin)
        ? []
        : [
            make(
              "p",
              "join-hint",
              "Installer hanya menerima https. Buka hub ini lewat alamat https-nya, lalu salin perintahnya dari sana.",
            ),
          ]),
    ),
    step(
      "Buka ulang Claude Code",
      make(
        "p",
        undefined,
        "Tutup semua sesinya, buka lagi, lalu beri satu tugas. Agent akan masuk.",
      ),
    ),
  );
  const help = make("details", "join-help");
  help.append(
    make("summary", undefined, "Tidak muncul, atau mau dilepas?"),
    make(
      "p",
      undefined,
      "Lihat alasannya di catatan hook. Kalau file itu tidak ada, hook belum menemui masalah: pastikan Claude Code sudah dibuka ulang.",
    ),
    snippet("log", "cat ~/.ngantor/hook.log").box,
    make("p", undefined, "Untuk melepas hook dari komputer itu:"),
    snippet("uninstall", "npx @ngantor/claude-code uninstall").box,
  );
  const machines = make("section", "join-machines");
  const claude = make("div");
  claude.append(claudeSteps, help, machines);

  // Hermes
  const config = snippet("hermes", hermesConfig(deps.origin, HOST_PLACEHOLDER));
  const host = field("join-host", "Nama mesin");
  const hostHint = make("p", "join-hint", "Huruf kecil, angka, atau tanda hubung. Maksimum 24.");
  hostHint.id = "join-host-hint";
  host.input.setAttribute("aria-describedby", hostHint.id);
  host.input.placeholder = "contoh: server-1";
  host.input.addEventListener("input", () => {
    const value = host.input.value.trim();
    const ok = HERMES_HOST.test(value);
    host.input.setAttribute("aria-invalid", String(value !== "" && !ok));
    config.set(hermesConfig(deps.origin, ok ? value : HOST_PLACEHOLDER));
  });
  const hermesSteps = make("ol", "steps");
  hermesSteps.append(
    step(
      "Simpan secret",
      make("p", undefined, "Minta nilainya ke admin hub, lalu tambahkan ke ~/.hermes/.env:"),
      snippet("secret", "NGANTOR_HERMES_SECRET=SECRET_DARI_ADMIN").box,
    ),
    step("Beri nama mesin", host.label, host.input, hostHint),
    step(
      "Tambahkan hook",
      make(
        "p",
        undefined,
        "Masukkan ke ~/.hermes/config.yaml. Kalau bagian hooks sudah ada, gabungkan isinya.",
      ),
      config.box,
    ),
    step(
      "Mulai ulang dan periksa",
      snippet("restart", "hermes gateway restart").box,
      snippet("check", "hermes hooks list").box,
      make("p", undefined, "Baris ngantor harus bertanda signed, bukan UNSIGNED."),
    ),
  );
  const hermes = make("div");
  hermes.append(hermesSteps);
  hermes.hidden = true;

  const showTab = (which: "claude" | "hermes") => {
    claude.hidden = which !== "claude";
    hermes.hidden = which !== "hermes";
    claudeTab.setAttribute("aria-pressed", String(which === "claude"));
    hermesTab.setAttribute("aria-pressed", String(which === "hermes"));
  };
  claudeTab.addEventListener("click", () => showTab("claude"));
  hermesTab.addEventListener("click", () => showTab("hermes"));
  showTab("claude");

  dialog.append(head, intro, tabs, claude, hermes);
  const { overlay, close } = mountModal(doc, dialog, {
    fallbackFocus: "[data-action=join]",
    // Closing now would throw away a token the hub is about to create.
    canClose: () => !creating,
  });
  closeBtn.addEventListener("click", close);

  // A token still on screen is always named, so the command is never paired with the wrong machine.
  const setStatus = (text: string, error = false) => {
    const note = shown
      ? `Perintah di bawah berisi token untuk ${shown.name}. Salin sekarang, karena hanya tampil sekali.`
      : "";
    status.textContent = [text, note].filter((t) => t !== "").join(" ");
    status.classList.toggle("bad", error);
  };
  const forgetToken = () => {
    shown = null;
    command.set(claudeCommand(deps.origin, TOKEN_PLACEHOLDER));
  };
  // A token that was already made stays valid, so it stays on screen until the dialog closes.
  const sessionEnded = () => {
    mode = "public";
    renderVisitor();
    setStatus(ERROR_TEXT.unauthorized, true);
    if (!dialog.contains(doc.activeElement)) dialog.focus();
  };

  const list = make("ul", "machines");
  const listNote = make("p", "join-hint");
  const listStatus = make("p", "join-status");
  listStatus.setAttribute("aria-live", "polite");
  let known: TokenInfo[] = [];

  const machineRow = (info: TokenInfo) => {
    const li = make("li");
    li.dataset.id = info.id;
    const who = make("span", "machine");
    const when = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium" });
    who.append(
      make("b", undefined, info.name),
      make("small", undefined, `dibuat ${when.format(new Date(info.createdAt))}`),
    );
    const revoke = button(REVOKE_LABEL);
    revoke.setAttribute("aria-describedby", `machine-${info.id}`);
    who.id = `machine-${info.id}`;
    revoke.addEventListener("blur", () => {
      if (!revoke.disabled) revoke.textContent = REVOKE_LABEL;
    });
    revoke.addEventListener("click", async (e) => {
      if (revoke.textContent === REVOKE_LABEL) {
        revoke.textContent = "Yakin cabut?";
        return;
      }
      // The second half of a double click is not a confirmation.
      if (e.detail > 1) return;
      revoke.disabled = true;
      const r = await deps.revokeToken(info.id);
      if (!overlay.isConnected) return;
      if (!r.ok && r.error === "unauthorized") return sessionEnded();
      if (!r.ok && r.error !== "not_found") {
        revoke.disabled = false;
        revoke.textContent = REVOKE_LABEL;
        listStatus.textContent = ERROR_TEXT[r.error];
        listStatus.classList.add("bad");
        revoke.focus();
        return;
      }
      if (shown?.id === info.id) {
        forgetToken();
        setStatus("");
      }
      listStatus.textContent = `Token ${info.name} dicabut. Event berikutnya dari mesin itu ditolak.`;
      listStatus.classList.remove("bad");
      known = known.filter((t) => t.id !== info.id);
      renderList();
      dialog.focus();
    });
    li.append(who, revoke);
    return li;
  };
  const renderList = () => {
    list.replaceChildren(
      ...(known.length > 0
        ? known.map(machineRow)
        : [make("li", "empty", "Belum ada mesin yang dibuat dari sini.")]),
    );
  };
  const loadList = async () => {
    list.replaceChildren(make("li", "empty", "Memuat daftar mesin…"));
    listNote.textContent = "";
    const r = await deps.listTokens();
    if (!overlay.isConnected || mode !== "detail") return;
    if (r.ok) {
      // A token made while the list was loading may be missing from the reply.
      known = [...r.tokens, ...known.filter((k) => !r.tokens.some((t) => t.id === k.id))];
      renderList();
      if (r.envTokens > 0) {
        listNote.textContent = `${r.envTokens} token lain diatur lewat NGANTOR_TOKEN_HASHES di server dan tidak bisa dicabut dari sini.`;
      }
      return;
    }
    if (r.error === "unauthorized") return sessionEnded();
    const li = make("li", "empty", "Daftar mesin gagal dimuat. ");
    const retry = button("Coba lagi");
    retry.addEventListener("click", () => {
      dialog.focus();
      void loadList();
    });
    li.append(retry);
    list.replaceChildren(li);
  };

  const renderVisitor = () => {
    const login = button("Masuk sebagai admin");
    login.addEventListener("click", () => {
      close();
      deps.onLogin();
    });
    tokenArea.replaceChildren(
      make(
        "p",
        undefined,
        "Minta token ke admin hub ini, lalu ganti TOKEN_KAMU di langkah berikutnya. Kalau kamu adminnya, masuk untuk membuat token di sini.",
      ),
      login,
    );
    machines.replaceChildren();
    machines.hidden = true;
  };

  const renderAdmin = () => {
    const form = make("form", "join-form");
    form.noValidate = true;
    const name = field("join-name", "Nama mesin");
    name.input.maxLength = MAX_NAME_CHARS;
    name.input.placeholder = "contoh: laptop kantor";
    const submit = make("button", "btn", "Buat token");
    submit.type = "submit";
    form.append(name.label, name.input, submit);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      const value = name.input.value.trim();
      if (value === "") {
        setStatus("Isi nama mesin dulu.", true);
        name.input.focus();
        return;
      }
      submit.disabled = true;
      creating = true;
      setStatus("");
      const r = await deps.createToken(value);
      creating = false;
      submit.disabled = false;
      if (!overlay.isConnected) return;
      if (!r.ok) {
        if (r.error === "unauthorized") return sessionEnded();
        setStatus(r.error === "network" ? LOST_REPLY_TEXT : ERROR_TEXT[r.error], true);
        if (r.error === "network") void loadList();
        name.input.focus();
        return;
      }
      shown = r.info;
      command.set(claudeCommand(deps.origin, r.token));
      setStatus("");
      name.input.value = "";
      known = [...known, r.info];
      renderList();
      command.copy.focus();
    });
    tokenArea.replaceChildren(form);
    machines.replaceChildren(make("h3", undefined, "Mesin terdaftar"), list, listStatus, listNote);
    machines.hidden = false;
    known = [];
    void loadList();
  };

  if (mode === "detail") renderAdmin();
  else renderVisitor();
  closeBtn.focus();

  return {
    setMode(next) {
      if (next === reported || !overlay.isConnected) return;
      reported = next;
      if (next === mode) return;
      if (next === "public") return sessionEnded();
      mode = next;
      renderAdmin();
      setStatus("");
    },
  };
}
