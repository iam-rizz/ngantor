#!/usr/bin/env node
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { DetailLevel } from "@ngantor/core";
import { install, uninstall } from "./install";

const USAGE = `Usage:
  ngantor-claude-code install --url <hub> --token <ngt_live_...> [--detail none|basic|full]
  ngantor-claude-code uninstall`;

const isDetail = (x: string): x is DetailLevel => x === "none" || x === "basic" || x === "full";

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      url: { type: "string" },
      token: { type: "string" },
      detail: { type: "string", default: "basic" },
      home: { type: "string" },
    },
  });
  const home = values.home ?? homedir();
  const command = positionals[0];
  if (command === "install") {
    if (!values.url || !values.token) throw new Error(`--url and --token are required\n${USAGE}`);
    const detail = values.detail ?? "basic";
    if (!isDetail(detail)) throw new Error(`--detail must be none, basic or full\n${USAGE}`);
    const hookSource = fileURLToPath(new URL("./hook.mjs", import.meta.url));
    await install({ home, url: values.url, token: values.token, detail, hookSource });
    console.log("Ngantor hook installed. Restart Claude Code sessions to apply.");
  } else if (command === "uninstall") {
    await uninstall({ home });
    console.log("Ngantor hook removed. Restart Claude Code sessions to apply.");
    console.log(
      "Kept ~/.ngantor/hook.log and ~/.ngantor/warned.json in case you want to read them.",
    );
  } else {
    throw new Error(USAGE);
  }
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(`ngantor: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
