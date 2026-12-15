// Usage: npm run -s token -w packages/hub -- [--format wrangler|env]
import { generateToken, sha256Hex } from "@ngantor/core";

const FORMATS = ["wrangler", "env"];

function usage(reason: string): never {
  console.error(reason);
  console.error("Usage: npm run -s token -w packages/hub -- [--format wrangler|env]");
  console.error(
    "  wrangler (default): the token, its hash and the wrangler command that stores it.",
  );
  console.error("  env: only NGANTOR_TOKEN_HASHES=<hash> on stdout; the token goes to stderr.");
  process.exit(1);
}

const formatFlag = process.argv.indexOf("--format");
const format = formatFlag < 0 ? "wrangler" : process.argv[formatFlag + 1];
if (format === undefined || !FORMATS.includes(format)) {
  usage(`Unknown --format ${format ?? "(missing)"}.`);
}

const token = generateToken();
const hash = await sha256Hex(token);

if (format === "env") {
  // stdout stays one pasteable .env line; the raw token only reaches the terminal.
  console.error(`Token (store it in the agent adapter, shown only once):\n  ${token}\n`);
  console.error(
    "NGANTOR_TOKEN_HASHES is a comma-separated list: append the hash to an existing value.",
  );
  console.log(`NGANTOR_TOKEN_HASHES=${hash}`);
} else {
  console.log(`Token (store it in the agent adapter, shown only once):\n  ${token}\n`);
  console.log(`SHA-256 hash (what the hub stores):\n  ${hash}\n`);
  console.log("Register it on the hub. NGANTOR_TOKEN_HASHES is a comma-separated list, so append");
  console.log("the new hash to the existing value instead of replacing it:");
  console.log("  npx wrangler secret put NGANTOR_TOKEN_HASHES");
  console.log(`  # value: <existing hashes>,${hash}`);
}
