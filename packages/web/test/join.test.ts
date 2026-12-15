import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { claudeCommand, hermesConfig, type JoinDeps, openJoinModal } from "../src/join";

const ORIGIN = "https://hub.test";
const INFO = {
  id: "abc",
  name: "laptop",
  kind: "claude-code" as const,
  createdAt: "2026-12-15T00:00:00.000Z",
};
const TOKEN = `ngt_live_${"A".repeat(43)}`;
const flush = () => new Promise((r) => setTimeout(r, 0));

function open(over: Partial<JoinDeps> = {}) {
  const deps: JoinDeps = {
    origin: ORIGIN,
    officeName: "Ngantor",
    mode: "public",
    listTokens: vi.fn(async () => ({ ok: true as const, tokens: [INFO], envTokens: 2 })),
    createToken: vi.fn(async () => ({
      ok: true as const,
      token: TOKEN,
      info: { ...INFO, id: "new", name: "server" },
    })),
    revokeToken: vi.fn(async () => ({ ok: true as const })),
    copy: vi.fn(async () => true),
    onLogin: vi.fn(),
    ...over,
  };
  const modal = openJoinModal(document, deps);
  return { deps, modal };
}

const dialog = () => document.querySelector(".join") as HTMLElement;
const text = () => dialog().textContent ?? "";
const button = (name: string | RegExp, root: ParentNode = dialog()) => {
  const all = [...root.querySelectorAll("button")].filter((b) => !b.closest("[hidden]"));
  return all.find((b) =>
    typeof name === "string" ? b.textContent === name : name.test(b.textContent ?? ""),
  );
};
const command = () => dialog().querySelector("[data-snippet=claude] code")?.textContent;

async function create(name: string) {
  const input = document.querySelector<HTMLInputElement>("#join-name") as HTMLInputElement;
  input.value = name;
  button("Buat token")?.click();
  await flush();
}

beforeEach(() => {
  document.body.innerHTML = '<button id="join">Gabung</button>';
  document.querySelector<HTMLElement>("#join")?.focus();
});

describe("snippets", () => {
  it("builds one command without shell-specific syntax", () => {
    expect(claudeCommand(ORIGIN, TOKEN)).toBe(
      `npx @ngantor/claude-code install --url ${ORIGIN} --token ${TOKEN}`,
    );
  });

  it("matches the published Hermes example config", () => {
    const example = readFileSync("../../adapters/hermes/config.example.yaml", "utf8")
      .split("\n")
      .filter((line) => !line.startsWith("#"))
      .join("\n")
      .trim()
      .replace("YOUR_HUB", "hub.test")
      .replace("YOUR_MACHINE", "srv1");
    expect(hermesConfig(ORIGIN, "host=srv1")).toBe(example);
  });
});

describe("join dialog for visitors", () => {
  it("is an accessible dialog that returns focus on Escape", () => {
    open();
    expect(dialog().getAttribute("role")).toBe("dialog");
    expect(dialog().getAttribute("aria-modal")).toBe("true");
    expect(text()).toContain("Gabung ke Ngantor");
    expect(dialog().contains(document.activeElement)).toBe(true);
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(document.querySelector(".join")).toBeNull();
    expect(document.activeElement?.id).toBe("join");
  });

  it("shows the guide with a placeholder and asks for a token from the admin", () => {
    const { deps } = open();
    expect(command()).toBe(claudeCommand(ORIGIN, "TOKEN_KAMU"));
    expect(text()).toContain("Minta token ke admin hub ini");
    expect(document.querySelector("#join-name")).toBeNull();
    expect(deps.listTokens).not.toHaveBeenCalled();
    button("Masuk sebagai admin")?.click();
    expect(deps.onLogin).toHaveBeenCalledOnce();
    expect(document.querySelector(".join")).toBeNull();
  });

  it("opens only once", () => {
    open();
    open();
    expect(document.querySelectorAll(".join")).toHaveLength(1);
  });

  it("switches to Hermes and checks the machine name", () => {
    open();
    button("Hermes")?.click();
    expect(button("Hermes")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Claude Code")?.getAttribute("aria-pressed")).toBe("false");
    const snippet = () => dialog().querySelector("[data-snippet=hermes] code")?.textContent;
    expect(snippet()).toContain("host=NAMA_MESIN");
    const host = document.querySelector("#join-host") as HTMLInputElement;
    const type = (v: string) => {
      host.value = v;
      host.dispatchEvent(new Event("input", { bubbles: true }));
    };
    type("srv1");
    expect(snippet()).toBe(hermesConfig(ORIGIN, "host=srv1"));
    expect(host.getAttribute("aria-invalid")).toBe("false");
    type("Srv 1!");
    expect(snippet()).toContain("host=NAMA_MESIN");
    expect(host.getAttribute("aria-invalid")).toBe("true");
  });
});

describe("join dialog for the admin", () => {
  it("creates a token, fills the command and lists the machine", async () => {
    const { deps } = open({ mode: "detail" });
    await flush();
    expect(text()).toContain("laptop");
    expect(text()).toContain("2 token lain");
    await create("  server ");
    expect(deps.createToken).toHaveBeenCalledWith("server", "claude-code");
    expect(command()).toBe(claudeCommand(ORIGIN, TOKEN));
    expect(text()).toContain("hanya tampil sekali");
    expect(text()).toContain("server");
    button("Salin", dialog().querySelector("[data-snippet=claude]") as Element)?.click();
    await flush();
    expect(deps.copy).toHaveBeenCalledWith(claudeCommand(ORIGIN, TOKEN));
    expect(button("Tersalin")).toBeTruthy();
  });

  it("does not send an empty name", async () => {
    const { deps } = open({ mode: "detail" });
    await create("   ");
    expect(deps.createToken).not.toHaveBeenCalled();
    expect(text()).toContain("Isi nama mesin");
  });

  it.each([
    ["name_taken", "Nama itu sudah dipakai"],
    ["token_limit", "Batas 50 mesin"],
    ["network", "Tidak bisa menghubungi hub"],
  ] as const)("explains %s", async (error, want) => {
    open({ mode: "detail", createToken: vi.fn(async () => ({ ok: false as const, error })) });
    await create("server");
    expect(text()).toContain(want);
    expect(command()).toContain("TOKEN_KAMU");
  });

  it("falls back to the visitor view when the session ended", async () => {
    const { modal } = open({
      mode: "detail",
      createToken: vi.fn(async () => ({ ok: false as const, error: "unauthorized" as const })),
    });
    await create("server");
    expect(text()).toContain("Sesi berakhir");
    expect(button("Masuk sebagai admin")).toBeTruthy();
    // The page repeats the mode it knows on every office event; only a change may switch the view.
    modal?.setMode("detail");
    expect(text()).toContain("Sesi berakhir");
  });

  it("revokes after a second click and drops the shown token", async () => {
    const { deps } = open({ mode: "detail" });
    await flush();
    await create("server");
    const row = () => dialog().querySelector("[data-id=new]") as HTMLElement;
    button("Cabut", row())?.click();
    expect(deps.revokeToken).not.toHaveBeenCalled();
    button("Yakin cabut?", row())?.click();
    await flush();
    expect(deps.revokeToken).toHaveBeenCalledWith("new");
    expect(row()).toBeNull();
    expect(command()).toContain("TOKEN_KAMU");
    expect(dialog().contains(document.activeElement)).toBe(true);
  });

  it("shows loading, failure with retry, and empty states", async () => {
    const listTokens = vi
      .fn<JoinDeps["listTokens"]>()
      .mockResolvedValueOnce({ ok: false, error: "network" })
      .mockResolvedValueOnce({ ok: true, tokens: [], envTokens: 0 });
    open({ mode: "detail", listTokens });
    expect(text()).toContain("Memuat daftar mesin");
    await flush();
    expect(text()).toContain("Daftar mesin gagal dimuat");
    button("Coba lagi")?.click();
    await flush();
    expect(text()).toContain("Belum ada mesin");
    expect(text()).not.toContain("token lain");
  });

  it("renders a hostile machine name as text", async () => {
    const name = "<img src=x onerror=alert(1)>";
    open({
      mode: "detail",
      listTokens: vi.fn(async () => ({
        ok: true as const,
        tokens: [{ ...INFO, name }],
        envTokens: 0,
      })),
    });
    await flush();
    expect(dialog().querySelector("img")).toBeNull();
    expect(text()).toContain(name);
  });

  it("switches to the admin view when the session arrives while open", async () => {
    const { deps, modal } = open();
    modal?.setMode("detail");
    await flush();
    expect(deps.listTokens).toHaveBeenCalledOnce();
    modal?.setMode("detail");
    expect(deps.listTokens).toHaveBeenCalledOnce();
    expect(document.querySelector("#join-name")).not.toBeNull();
  });

  it("keeps the visible token when copying is blocked", async () => {
    open({ mode: "detail", copy: vi.fn(async () => false) });
    await create("server");
    button("Salin", dialog().querySelector("[data-snippet=claude]") as Element)?.click();
    await flush();
    expect(button("Tekan Ctrl+C")).toBeTruthy();
    expect(document.getSelection()?.toString()).toBe(claudeCommand(ORIGIN, TOKEN));
  });
});

describe("join dialog focus and interruptions", () => {
  const press = (key: string, shiftKey = false) =>
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }),
    );
  const summary = () => dialog().querySelector("summary") as HTMLElement;

  it("wraps Tab at the last reachable control, not one inside closed details", () => {
    open();
    expect(document.activeElement).toBe(button("Tutup"));
    press("Tab", true);
    expect(document.activeElement).toBe(summary());
    press("Tab");
    expect(document.activeElement).toBe(button("Tutup"));
  });

  it("still closes on Escape after focus fell back to the page", () => {
    open();
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    press("Escape");
    expect(document.querySelector(".join")).toBeNull();
    expect(document.activeElement?.id).toBe("join");
  });

  it("returns focus to the join button when nothing had focus before", () => {
    document.body.innerHTML = '<button data-action="join">Gabung</button>';
    open();
    press("Escape");
    expect(document.activeElement).toBe(document.querySelector("[data-action=join]"));
  });

  it("keeps the one-time token visible when the session ends", async () => {
    const { modal } = open({ mode: "detail" });
    await create("server");
    modal?.setMode("public");
    expect(command()).toBe(claudeCommand(ORIGIN, TOKEN));
    expect(text()).toContain("Sesi berakhir");
    expect(text()).toContain("token untuk server");
  });

  it("says so when the session ends without a token", () => {
    const { modal } = open({ mode: "detail" });
    modal?.setMode("public");
    expect(text()).toContain("Sesi berakhir");
    expect(command()).toContain("TOKEN_KAMU");
  });

  it("cannot be closed while a token is being created", async () => {
    let finish: (r: Awaited<ReturnType<JoinDeps["createToken"]>>) => void = () => {};
    open({ mode: "detail", createToken: () => new Promise((r) => (finish = r)) });
    await create("server");
    press("Escape");
    button("Tutup")?.click();
    expect(document.querySelector(".join")).not.toBeNull();
    finish({ ok: true, token: TOKEN, info: { ...INFO, id: "new", name: "server" } });
    await flush();
    expect(command()).toBe(claudeCommand(ORIGIN, TOKEN));
    press("Escape");
    expect(document.querySelector(".join")).toBeNull();
  });

  it("reloads the list after a lost reply, because the token may exist", async () => {
    const { deps } = open({
      mode: "detail",
      createToken: vi.fn(async () => ({ ok: false as const, error: "network" as const })),
    });
    await create("server");
    expect(deps.listTokens).toHaveBeenCalledTimes(2);
    expect(text()).toContain("Periksa daftar mesin");
  });

  it("names the machine of the token still shown after a failed create", async () => {
    const createToken = vi
      .fn<JoinDeps["createToken"]>()
      .mockResolvedValueOnce({ ok: true, token: TOKEN, info: { ...INFO, id: "new", name: "A" } })
      .mockResolvedValueOnce({ ok: false, error: "name_taken" });
    open({ mode: "detail", createToken });
    await create("A");
    await create("B");
    expect(text()).toContain("Nama itu sudah dipakai");
    expect(text()).toContain("token untuk A");
  });

  it("reports a failed revoke, keeps focus and the env note", async () => {
    open({
      mode: "detail",
      revokeToken: vi.fn(async () => ({ ok: false as const, error: "network" as const })),
    });
    await flush();
    const row = dialog().querySelector("[data-id=abc]") as HTMLElement;
    button("Cabut", row)?.click();
    button("Yakin cabut?", row)?.click();
    await flush();
    const alert = [...dialog().querySelectorAll("[aria-live]")].map((n) => n.textContent).join("");
    expect(alert).toContain("Tidak bisa menghubungi hub");
    expect(text()).toContain("2 token lain");
    expect(document.activeElement).toBe(button("Cabut", row));
  });

  it("does not revoke on a double click", async () => {
    const { deps } = open({ mode: "detail" });
    await flush();
    const row = dialog().querySelector("[data-id=abc]") as HTMLElement;
    const revoke = button("Cabut", row) as HTMLElement;
    revoke.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    revoke.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    expect(deps.revokeToken).not.toHaveBeenCalled();
    expect(revoke.textContent).toBe("Yakin cabut?");
  });

  it.each([
    ["http://192.168.1.5:8787", true],
    ["http://localhost:8787", false],
    ["https://hub.test", false],
  ])("warns on %s that the installer needs https: %s", (origin, warns) => {
    open({ origin });
    expect(text().includes("hanya menerima https")).toBe(warns);
  });
});

describe("Hermes secrets", () => {
  const SECRET = `ngt_hermes_${"B".repeat(43)}`;
  const HERMES = { ...INFO, id: "0123456789ab", name: "srv1", kind: "hermes" as const };
  const code = (kind: string) =>
    dialog().querySelector(`[data-snippet=${kind}] code`)?.textContent ?? "";
  const created = () => vi.fn(async () => ({ ok: true as const, token: SECRET, info: HERMES }));
  const make = async (name: string) => {
    (document.querySelector("#join-host") as HTMLInputElement).value = name;
    button("Buat secret")?.click();
    await flush();
  };

  it("creates a secret and fills both the .env line and the config", async () => {
    const { deps } = open({ mode: "detail", tab: "hermes", createToken: created() });
    await flush();
    await make(" srv1 ");
    expect(deps.createToken).toHaveBeenCalledWith("srv1", "hermes");
    expect(code("secret")).toBe(`NGANTOR_HERMES_SECRET=${SECRET}`);
    expect(code("hermes")).toBe(hermesConfig(ORIGIN, "machine=0123456789ab"));
    expect(text()).toContain("secret untuk srv1");
    // The other tab keeps its own placeholder.
    expect(command()).toContain("TOKEN_KAMU");
    expect(dialog().querySelector("[data-id='0123456789ab']")?.textContent).toContain("Hermes");
    expect(dialog().querySelector("[data-id=abc]")?.textContent).toContain("Claude Code");
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(dialog());
  });

  it("explains a name the hook URL cannot carry without asking the hub", async () => {
    const { deps } = open({ mode: "detail", tab: "hermes" });
    await make("Server Kantor");
    expect(deps.createToken).not.toHaveBeenCalled();
    expect(text()).toContain("huruf kecil, angka, atau tanda hubung");
  });

  it("puts the placeholders back when the shown machine is revoked", async () => {
    open({ mode: "detail", tab: "hermes", createToken: created() });
    await make("srv1");
    const row = dialog().querySelector("[data-id='0123456789ab']") as HTMLElement;
    button("Cabut", row)?.click();
    button("Yakin cabut?", row)?.click();
    await flush();
    expect(code("secret")).toContain("SECRET_DARI_ADMIN");
    expect(code("hermes")).toContain("machine=ID_MESIN");
  });

  it("keeps the secret and its config when the session ends", async () => {
    const { modal } = open({ mode: "detail", tab: "hermes", createToken: created() });
    await make("srv1");
    modal?.setMode("public");
    expect(code("secret")).toContain(SECRET);
    expect(code("hermes")).toContain("machine=0123456789ab");
    // Typing a shared-secret host name would pair this secret with the wrong URL.
    expect(document.querySelector("#join-host")).toBeNull();
  });

  it("drops the placeholder advice while a real secret is on screen", async () => {
    const { modal } = open({ mode: "detail", tab: "hermes", createToken: created() });
    await make("srv1");
    modal?.setMode("public");
    expect(text()).not.toContain("SECRET_DARI_ADMIN");
    expect(text()).toContain("secret untuk srv1");
    expect(button("Masuk sebagai admin")).toBeTruthy();
  });

  it("returns to the tab whose secret just arrived", async () => {
    let finish: (r: Awaited<ReturnType<JoinDeps["createToken"]>>) => void = () => {};
    open({
      mode: "detail",
      tab: "hermes",
      createToken: () => new Promise((resolve) => (finish = resolve)),
    });
    await make("srv1");
    button("Claude Code")?.click();
    finish({ ok: true, token: SECRET, info: HERMES });
    await flush();
    expect(button("Hermes")?.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement?.closest("[data-snippet=secret]")).not.toBeNull();
  });

  it("tells machines on the shared secret to replace the old lines", () => {
    open({ tab: "hermes" });
    expect(text()).toContain("ganti baris NGANTOR_HERMES_SECRET yang lama");
    expect(text()).toContain("ganti hook ngantor yang lama");
  });

  it("offers login in the Hermes tab and tells the page which tab to reopen", () => {
    const { deps } = open();
    button("Hermes")?.click();
    button("Masuk sebagai admin")?.click();
    expect(deps.onLogin).toHaveBeenCalledWith("hermes");
    open({ tab: "hermes" });
    expect(button("Hermes")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("lists machines under both tabs", async () => {
    open({ mode: "detail" });
    await flush();
    const row = dialog().querySelector("[data-id=abc]") as HTMLElement;
    expect(row.closest("[hidden]")).toBeNull();
    button("Hermes")?.click();
    expect(row.closest("[hidden]")).toBeNull();
  });
});
