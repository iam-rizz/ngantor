import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { claudeCommand, hermesConfig, type JoinDeps, openJoinModal } from "../src/join";

const ORIGIN = "https://hub.test";
const INFO = { id: "abc", name: "laptop", createdAt: "2026-12-15T00:00:00.000Z" };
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
    expect(hermesConfig(ORIGIN, "srv1")).toBe(example);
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
    expect(snippet()).toBe(hermesConfig(ORIGIN, "srv1"));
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
    expect(deps.createToken).toHaveBeenCalledWith("server");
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
