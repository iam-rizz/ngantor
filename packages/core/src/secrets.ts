const MASK = "***";

const PATTERNS: Array<[RegExp, string]> = [
  [/(authorization\s*:\s*)(?:(?:bearer|token|basic)\s+)?[^\s"']+/gi, `$1${MASK}`],
  [
    /\b([A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Za-z0-9_]*)=(?:"[^"]*"|'[^']*'|\S+)/g,
    `$1=${MASK}`,
  ],
  [/\bsk-[A-Za-z0-9_-]{10,}/g, MASK],
  [/\bgh[pousr]_[A-Za-z0-9]{10,}/g, MASK],
  [/\bgithub_pat_[A-Za-z0-9_]{10,}/g, MASK],
  [/\bxox[abprs]-[A-Za-z0-9-]{8,}/g, MASK],
  [/\bAKIA[0-9A-Z]{16}\b/g, MASK],
];

export function maskSecrets(s: string): string {
  let out = s;
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}
