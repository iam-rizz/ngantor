#!/usr/bin/env node
// Spike helper: appends the raw hook payload from stdin as one JSON line. Always exits 0.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const target = process.env.NGANTOR_CAPTURE || "./.capture/hooks.jsonl";
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  raw += c;
});
process.stdin.on("end", () => {
  try {
    mkdirSync(dirname(target), { recursive: true });
    let line;
    try {
      line = JSON.stringify(JSON.parse(raw));
    } catch {
      line = JSON.stringify({ _unparsed: raw });
    }
    appendFileSync(target, `${line}\n`);
  } catch {}
  process.exit(0);
});
process.stdin.on("error", () => process.exit(0));
