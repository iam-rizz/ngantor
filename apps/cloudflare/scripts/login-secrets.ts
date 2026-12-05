// Usage: read -rs P && printf %s "$P" | npm run -s login-secrets -w apps/cloudflare -- --user rizz
import { text } from "node:stream/consumers";
import { base64urlEncode, hashPassword } from "@ngantor/core";

const MIN_PASSWORD_LENGTH = 12;
const SESSION_SECRET_BYTES = 32;

function usage(reason: string): never {
  console.error(reason);
  console.error(
    'Usage: printf %s "$PASSWORD" | npm run -s login-secrets -w apps/cloudflare -- --user <name>',
  );
  console.error(`The password is read from stdin (min ${MIN_PASSWORD_LENGTH} characters).`);
  process.exit(1);
}

const userFlag = process.argv.indexOf("--user");
const user = userFlag >= 0 ? process.argv[userFlag + 1] : undefined;
if (!user) usage("Missing --user <name>.");

const password = await text(process.stdin);
if (password.length === 0) usage("Password is empty (nothing on stdin).");
if (password.length < MIN_PASSWORD_LENGTH)
  usage(`Password is too short (min ${MIN_PASSWORD_LENGTH} characters).`);

const hash = await hashPassword(password);
const sessionSecret = base64urlEncode(crypto.getRandomValues(new Uint8Array(SESSION_SECRET_BYTES)));

const secrets: [string, string][] = [
  ["NGANTOR_ADMIN_USER", user as string],
  ["NGANTOR_ADMIN_PASSWORD_HASH", hash],
  ["NGANTOR_SESSION_SECRET", sessionSecret],
];

console.log("Set these three secrets on the hub (run each command, paste the value when asked):\n");
for (const [name, value] of secrets) {
  console.log(`  npx wrangler secret put ${name}`);
  console.log(`  # value: ${value}\n`);
}
