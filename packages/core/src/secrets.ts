const MASK = "***";

// Names that signal a credential; a bare "key" is too common to mask on its own.
const SECRET_NAME = String.raw`[\w-]*(?:token|secret|passw(?:or)?d|[_-]key|apikey)[\w-]*`;

const PATTERNS: Array<[RegExp, string]> = [
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, `$1${MASK}@`],
  [
    /(["']?authorization["']?[ \t]*[:=][ \t]*["']?)(?:(?:bearer|token|basic)\s+)?[^\s"',}]+/gi,
    `$1${MASK}`,
  ],
  [/(\bx-[\w-]*(?:key|token|secret)[\w-]*[ \t]*:[ \t]*)[^\s"']+/gi, `$1${MASK}`],
  [new RegExp(String.raw`(--${SECRET_NAME}[ \t]+)(?!-)[^\s"']+`, "gi"), `$1${MASK}`],
  [
    new RegExp(String.raw`\b(${SECRET_NAME})[ \t]*=[ \t]*(?:"[^"]*"|'[^']*'|[^\s&"']+)`, "gi"),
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
