import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type HubEnv, parseTrustedProxies, type TrustedProxies } from "@ngantor/hub";

const DEFAULT_PORT = 8787;
const MAX_PORT = 65_535;
const DEFAULT_DATA_DIR = "./data";
// Relative to the repo root, not the process cwd, so `npm start -w apps/node` finds the build.
const DEFAULT_WEB_DIR = fileURLToPath(new URL("../../../packages/web/dist", import.meta.url));

const HUB_KEYS = [
  "NGANTOR_TOKEN_HASHES",
  "NGANTOR_PUBLIC_LABELS",
  "NGANTOR_ADMIN_USER",
  "NGANTOR_ADMIN_PASSWORD_HASH",
  "NGANTOR_SESSION_SECRET",
  "NGANTOR_HERMES_SECRET",
] as const satisfies readonly (keyof HubEnv)[];

export interface NodeConfig {
  port: number;
  dataDir: string;
  webDir: string;
  proxies: TrustedProxies;
  hub: HubEnv;
}

export function loadConfig(
  env: Record<string, string | undefined>,
): { ok: true; config: NodeConfig } | { ok: false; error: string } {
  const rawPort = env.PORT?.trim() || String(DEFAULT_PORT);
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port > MAX_PORT) {
    return { ok: false, error: `invalid PORT: ${rawPort}` };
  }

  const proxies = parseTrustedProxies(env.NGANTOR_TRUSTED_PROXIES);
  if (!proxies.ok) {
    return { ok: false, error: `invalid entry in NGANTOR_TRUSTED_PROXIES: ${proxies.bad}` };
  }

  const hub: HubEnv = {};
  for (const key of HUB_KEYS) {
    const value = env[key];
    if (value !== undefined) hub[key] = value;
  }

  return {
    ok: true,
    config: {
      port,
      dataDir: resolve(env.NGANTOR_DATA_DIR || DEFAULT_DATA_DIR),
      webDir: env.NGANTOR_WEB_DIR ? resolve(env.NGANTOR_WEB_DIR) : DEFAULT_WEB_DIR,
      proxies: proxies.proxies,
      hub,
    },
  };
}
