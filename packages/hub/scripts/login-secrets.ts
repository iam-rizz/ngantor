// Usage: read -rs P && printf %s "$P" | npm run -s login-secrets -w packages/hub -- --user rizz [--format wrangler|env]
import { text } from "node:stream/consumers";
import { base64urlEncode, hashPassword, MAX_CREDENTIAL_CHARS } from "@ngantor/core";

const MIN_PASSWORD_LENGTH = 12;
const SESSION_SECRET_BYTES = 32;
const WRANGLER_CONFIG = "apps/cloudflare/wrangler.jsonc";
const FORMATS = ["wrangler", "env"];

function usage(reason: string): never {
  console.error(reason);
  console.error(
    'Usage: printf %s "$PASSWORD" | npm run -s login-secrets -w packages/hub -- --user YOUR_NAME [--format wrangler|env]',
  );
  console.error(
    `The user name must be 1-${MAX_CREDENTIAL_CHARS} characters. The password is read from stdin (${MIN_PASSWORD_LENGTH}-${MAX_CREDENTIAL_CHARS} characters).`,
  );
  console.error(
    "  wrangler (default): wrangler commands with each value. env: NAME=value lines for a .env file.",
  );
  process.exit(1);
}

const formatFlag = process.argv.indexOf("--format");
const format = formatFlag < 0 ? "wrangler" : process.argv[formatFlag + 1];
if (format === undefined || !FORMATS.includes(format)) {
  usage(`Unknown --format ${format ?? "(missing)"}.`);
}

const userFlag = process.argv.indexOf("--user");
if (userFlag < 0 || process.argv[userFlag + 1] === undefined) usage("Missing --user YOUR_NAME.");
const user = process.argv[userFlag + 1] ?? "";
if (user.length === 0) usage("User name is empty.");
// The hub answers longer credentials with 400, so such a login could never succeed.
if (user.length > MAX_CREDENTIAL_CHARS) {
  usage(`User name is too long (max ${MAX_CREDENTIAL_CHARS} characters).`);
}
// Compose's .env has no escape for these: `'` ends a quoted value, `#` can start a comment, and a
// line break or control character would end or corrupt the line.
if (format === "env" && /['#\p{Cc}]/u.test(user)) {
  usage(
    "This user name cannot be written to a .env file: it contains ', # or a control character (such as a line break). Choose another name.",
  );
}

const password = await text(process.stdin);
if (password.length === 0) usage("Password is empty (nothing on stdin).");
if (password.length < MIN_PASSWORD_LENGTH) {
  usage(`Password is too short (min ${MIN_PASSWORD_LENGTH} characters).`);
}
if (password.length > MAX_CREDENTIAL_CHARS) {
  usage(`Password is too long (max ${MAX_CREDENTIAL_CHARS} characters).`);
}

const hash = await hashPassword(password);
const sessionSecret = base64urlEncode(crypto.getRandomValues(new Uint8Array(SESSION_SECRET_BYTES)));

const secrets: [string, string][] = [
  ["NGANTOR_ADMIN_USER", user],
  ["NGANTOR_ADMIN_PASSWORD_HASH", hash],
  ["NGANTOR_SESSION_SECRET", sessionSecret],
];

if (format === "env") {
  // Docker Compose expands $NAME inside unquoted env_file values, which would cut the password
  // hash apart at each `$`; single-quoted values are taken literally.
  for (const [name, value] of secrets) {
    console.log(value.includes("$") ? `${name}='${value}'` : `${name}=${value}`);
  }
} else {
  console.log(
    "Set these three secrets on the hub from the repo root (run each command, paste the value when asked):\n",
  );
  for (const [name, value] of secrets) {
    console.log(`  npx wrangler secret put ${name} -c ${WRANGLER_CONFIG}`);
    console.log(`  # value: ${value}\n`);
  }
}
