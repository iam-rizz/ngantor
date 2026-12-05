import { generateToken, sha256Hex } from "@ngantor/core";

const token = generateToken();
const hash = await sha256Hex(token);

console.log(`Token (store it in the agent adapter, shown only once):\n  ${token}\n`);
console.log(`SHA-256 hash (what the hub stores):\n  ${hash}\n`);
console.log("Register it on the hub. NGANTOR_TOKEN_HASHES is a comma-separated list, so append");
console.log("the new hash to the existing value instead of replacing it:");
console.log("  npx wrangler secret put NGANTOR_TOKEN_HASHES");
console.log(`  # value: <existing hashes>,${hash}`);
