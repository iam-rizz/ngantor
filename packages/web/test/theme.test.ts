import { beforeEach, describe, expect, it, vi } from "vitest";
import publicRaw from "../public/theme.json?raw";
import { SHIRTS, selectColor, setSelectColor, setShirtPalette, shirtPalette } from "../src/sprites";
import { applyTheme, DEFAULT_THEME, loadTheme, parseTheme } from "../src/theme";

const publicJson = JSON.parse(publicRaw);
const good = () => ({ ...publicJson });

describe("parseTheme", () => {
  it("public theme.json equals the defaults, which equal the 0.1c look", () => {
    expect(parseTheme(publicJson)).toEqual(DEFAULT_THEME);
    expect(DEFAULT_THEME.uniforms).toEqual([...SHIRTS]);
    expect(DEFAULT_THEME.name).toBe("Ngantor");
    expect(DEFAULT_THEME.accent).toBe("#e4572e");
  });

  it.each([
    ["empty name", { name: "" }],
    ["41-char name", { name: "x".repeat(41) }],
    ["numeric name", { name: 7 }],
    ["blank name", { name: "   \t " }],
  ])("falls back on %s alone", (_l, patch) => {
    const warn = vi.fn();
    const t = parseTheme({ ...good(), ...patch, accent: "#2e86e4" }, warn);
    expect(t.name).toBe(DEFAULT_THEME.name);
    expect(t.accent).toBe("#2e86e4");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each(["red", "#fff"])("falls back on accent %s alone", (accent) => {
    const warn = vi.fn();
    const t = parseTheme({ ...good(), name: "Kantor", accent }, warn);
    expect(t.accent).toBe(DEFAULT_THEME.accent);
    expect(t.name).toBe("Kantor");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([[[]], [["#112233", "nope"]]])("falls back on uniforms %j alone", (uniforms) => {
    const warn = vi.fn();
    const t = parseTheme({ ...good(), name: "Kantor", uniforms }, warn);
    expect(t.uniforms).toEqual(DEFAULT_THEME.uniforms);
    expect(t.name).toBe("Kantor");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("parses custom uniforms to numbers", () => {
    expect(parseTheme({ ...good(), uniforms: ["#000001", "#FFFFFF"] }).uniforms).toEqual([
      1, 0xffffff,
    ]);
  });

  it("cuts more than 8 uniforms to 8 with a warning", () => {
    const warn = vi.fn();
    const twenty = Array.from({ length: 20 }, (_, i) => `#0000${(i + 16).toString(16)}`);
    const t = parseTheme({ ...good(), uniforms: twenty }, warn);
    expect(t.uniforms).toHaveLength(8);
    expect(t.uniforms[0]).toBe(0x000010);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("uses all defaults and warns once when v is not 1", () => {
    const warn = vi.fn();
    expect(parseTheme({ ...good(), v: 2, name: "Kantor" }, warn)).toEqual(DEFAULT_THEME);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([[null], ["text"], [42], [[]]])("uses defaults for %j", (raw) => {
    expect(parseTheme(raw, () => {})).toEqual(DEFAULT_THEME);
  });

  it.each(["#ffffff", "#121316"])("keeps a low-contrast accent against %s but warns", (accent) => {
    const warn = vi.fn();
    const t = parseTheme({ ...good(), accent }, warn);
    expect(t.accent).toBe(accent);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/contrast/i);
  });

  it("does not warn about the default accent", () => {
    const warn = vi.fn();
    parseTheme(publicJson, warn);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("loadTheme", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  const res = (body: string, status = 200) => new Response(body, { status });

  it("fetches /theme.json without cache", async () => {
    const f = vi.fn(async () => res(JSON.stringify({ ...good(), name: "Kantor" })));
    const t = await loadTheme(f as unknown as typeof fetch);
    expect(t.name).toBe("Kantor");
    expect(f).toHaveBeenCalledWith("/theme.json", {
      cache: "no-store",
      signal: expect.any(AbortSignal),
    });
  });
  it("trims the name", () => {
    expect(parseTheme({ ...good(), name: "  Kantor  " }).name).toBe("Kantor");
  });
  it("counts the name length in code points, so 40 emoji fit and 41 do not", () => {
    const forty = "🏢".repeat(40);
    expect(forty.length).toBe(80);
    expect(parseTheme({ ...good(), name: forty }).name).toBe(forty);
    const warn = vi.fn();
    expect(parseTheme({ ...good(), name: "🏢".repeat(41) }, warn).name).toBe(DEFAULT_THEME.name);
    expect(warn).toHaveBeenCalled();
  });
  it("aborts a hung fetch after the timeout and returns defaults", async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const f = vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_res, rej) => {
            signal = init.signal as AbortSignal;
            signal.addEventListener("abort", () => rej(signal?.reason));
          }),
      );
      const p = loadTheme(f as unknown as typeof fetch);
      await vi.advanceTimersByTimeAsync(3000);
      expect(await p).toEqual(DEFAULT_THEME);
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it("returns defaults on a rejected fetch", async () => {
    const f = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(await loadTheme(f as unknown as typeof fetch)).toEqual(DEFAULT_THEME);
  });
  it("returns defaults on 404", async () => {
    const f = vi.fn(async () => res("nope", 404));
    expect(await loadTheme(f as unknown as typeof fetch)).toEqual(DEFAULT_THEME);
  });
  it("returns defaults on invalid JSON", async () => {
    const f = vi.fn(async () => res("{not json"));
    expect(await loadTheme(f as unknown as typeof fetch)).toEqual(DEFAULT_THEME);
  });
});

describe("applyTheme", () => {
  beforeEach(() => {
    document.title = "keep";
    document.documentElement.style.removeProperty("--accent");
    document.body.innerHTML = '<h1 class="brand">Ngantor<span>.</span></h1>';
  });

  it("renders a hostile name as text and keeps the span", () => {
    const name = "<img src=x onerror=alert(1)>";
    applyTheme(document, { ...DEFAULT_THEME, name });
    const brand = document.querySelector(".brand") as HTMLElement;
    expect(brand.textContent?.startsWith(name)).toBe(true);
    expect(document.querySelector("img")).toBeNull();
    expect(brand.querySelector("span")?.textContent).toBe(".");
    expect(document.title).toBe("keep");
  });

  it("sets --accent on the root", () => {
    applyTheme(document, { ...DEFAULT_THEME, accent: "#112233" });
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("#112233");
  });
});

describe("setShirtPalette", () => {
  it("clamps to 8 slots, ignores an empty palette", () => {
    setShirtPalette(Array.from({ length: 20 }, (_, i) => i));
    expect(shirtPalette()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    setShirtPalette([]);
    expect(shirtPalette()).toHaveLength(8);
    setShirtPalette([...SHIRTS]);
  });
});

describe("setSelectColor", () => {
  it("defaults to the default accent and follows the theme accent", () => {
    expect(selectColor()).toBe(Number.parseInt(DEFAULT_THEME.accent.slice(1), 16));
    setSelectColor(0x2e86de);
    expect(selectColor()).toBe(0x2e86de);
    setSelectColor(0xe4572e);
  });
});
