import { SHIRTS } from "./sprites";

export interface Theme {
  name: string;
  accent: string;
  uniforms: number[];
}

export const MAX_UNIFORMS = 8;
export const MAX_NAME_LENGTH = 40;
const THEME_TIMEOUT_MS = 3000;
const THEME_URL = "/theme.json";
const SUPPORTED_VERSION = 1;
const MIN_CONTRAST = 3;
const LIGHT_BG = "#ffffff";
const DARK_BG = "#121316";
const HEX = /^#[0-9a-fA-F]{6}$/;

export const DEFAULT_THEME: Theme = {
  name: "Ngantor",
  accent: "#e4572e",
  uniforms: [...SHIRTS],
};

const channel = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 0xff) + 0.0722 * channel(n & 0xff);
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

export function parseTheme(raw: unknown, warn: (msg: string) => void = () => {}): Theme {
  const fallback = (): Theme => ({ ...DEFAULT_THEME, uniforms: [...DEFAULT_THEME.uniforms] });
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fallback();
  const obj = raw as Record<string, unknown>;
  if (obj.v !== SUPPORTED_VERSION) {
    warn(`theme.json: unsupported "v" (${String(obj.v)}), using defaults`);
    return fallback();
  }
  const theme = fallback();

  const name = typeof obj.name === "string" ? obj.name.trim() : "";
  // Counted in code points so an emoji is one character, as a person would count it.
  const chars = Array.from(name).length;
  if (chars > 0 && chars <= MAX_NAME_LENGTH) {
    theme.name = name;
  } else {
    warn(`theme.json: "name" must be 1-${MAX_NAME_LENGTH} characters, using default`);
  }

  const { accent } = obj;
  if (typeof accent === "string" && HEX.test(accent)) {
    theme.accent = accent;
    if (Math.min(contrast(accent, LIGHT_BG), contrast(accent, DARK_BG)) < MIN_CONTRAST) {
      warn(
        `theme.json: "accent" has low contrast (under ${MIN_CONTRAST}:1) on a light or dark background`,
      );
    }
  } else {
    warn(`theme.json: "accent" must be a #rrggbb colour, using default`);
  }

  const { uniforms } = obj;
  if (
    Array.isArray(uniforms) &&
    uniforms.length > 0 &&
    uniforms.every((u) => typeof u === "string" && HEX.test(u))
  ) {
    if (uniforms.length > MAX_UNIFORMS) {
      warn(
        `theme.json: "uniforms" has ${uniforms.length} colours, keeping the first ${MAX_UNIFORMS}`,
      );
    }
    theme.uniforms = (uniforms as string[])
      .slice(0, MAX_UNIFORMS)
      .map((u) => Number.parseInt(u.slice(1), 16));
  } else {
    warn(`theme.json: "uniforms" must be 1-${MAX_UNIFORMS} #rrggbb colours, using defaults`);
  }
  return theme;
}

const warnToConsole = (msg: string) => console.warn(msg);

export async function loadTheme(fetchFn: typeof fetch, url = THEME_URL): Promise<Theme> {
  try {
    const res = await fetchFn(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(THEME_TIMEOUT_MS),
    });
    if (!res.ok) {
      warnToConsole(`theme.json: HTTP ${res.status}, using defaults`);
      return parseTheme(null);
    }
    return parseTheme(await res.json(), warnToConsole);
  } catch (err) {
    warnToConsole(`theme.json could not be loaded, using defaults: ${String(err)}`);
    return parseTheme(null);
  }
}

export function applyTheme(doc: Document, theme: Theme): void {
  const brand = doc.querySelector(".brand");
  const first = brand?.firstChild;
  if (first && first.nodeType === 3) first.textContent = theme.name;
  else brand?.prepend(doc.createTextNode(theme.name));
  doc.documentElement.style.setProperty("--accent", theme.accent);
}
