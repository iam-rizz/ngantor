import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DetailLevel } from "@ngantor/core";

export interface AdapterConfig {
  url: string;
  token: string;
  detail: DetailLevel;
  detailInvalid?: true;
}

// An unrecognised value may be a typo of a stricter level, so fail closed.
const FALLBACK_DETAIL: DetailLevel = "none";
const isDetail = (x: unknown): x is DetailLevel => x === "none" || x === "basic" || x === "full";
const nonEmpty = (x: unknown): string | undefined =>
  typeof x === "string" && x.trim().length > 0 ? x.trim() : undefined;

function readFile(home: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(home, ".ngantor", "config.json"), "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function loadConfig(env: NodeJS.ProcessEnv, home: string): AdapterConfig | null {
  const file = readFile(home);
  const url = nonEmpty(env.NGANTOR_URL) ?? nonEmpty(file.url);
  const token = nonEmpty(env.NGANTOR_TOKEN) ?? nonEmpty(file.token);
  if (!url || !token) return null;
  const rawDetail = nonEmpty(env.NGANTOR_DETAIL) ?? file.detail;
  if (rawDetail === undefined) return { url, token, detail: "basic" };
  if (isDetail(rawDetail)) return { url, token, detail: rawDetail };
  return { url, token, detail: FALLBACK_DETAIL, detailInvalid: true };
}
