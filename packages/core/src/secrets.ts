const MASK = "***";

// Names are matched once as a plain [\w-]+ run and judged in a callback. A keyword inside a
// leading [\w-]* would backtrack cubically on adversarial input.
const NAME_START = String.raw`(?<![\w-])`;
// A bare run may continue into quoted segments, and a stray unterminated quote swallows the rest of
// the token, so `token=abc"def` cannot leak `def`.
const VALUE = String.raw`(?:"[^"]*"|'[^']*'|[^\s&"'])+(?:["'][^\s&]*)?|["'][^\s&]*`;

const hasSecretWord = (name: string): boolean => {
  const n = name.toLowerCase().replace(/^-+/, "");
  return (
    /token|secret|passw(?:or)?d|apikey|(?:access|private|auth)key/.test(n) ||
    n.split(/[_-]/).includes("key")
  );
};

// Only the name and separator are consumed per match, so a non-secret name (like "https:") does not
// swallow a secret that follows inside its value.
function maskAssignments(s: string): string {
  const head = new RegExp(String.raw`${NAME_START}([\w-]+)[ \t]*([=:])[ \t]*`, "g");
  const value = new RegExp(VALUE, "y");
  let out = "";
  let last = 0;
  for (let m = head.exec(s); m !== null; m = head.exec(s)) {
    const name = m[1] as string;
    if (!hasSecretWord(name)) continue;
    value.lastIndex = head.lastIndex;
    const v = value.exec(s);
    if (!v) continue;
    out += `${s.slice(last, m.index)}${name}${m[2] === "=" ? "=" : ": "}${MASK}`;
    last = head.lastIndex = value.lastIndex;
  }
  return out + s.slice(last);
}

const PATTERNS: Array<[RegExp, string]> = [
  [/(?<![\w+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, `$1${MASK}@`],
  [/(["']?authorization["']?[ \t]*[:=][ \t]*["']?)[^"'\r\n]+/gi, `$1${MASK}`],
];

export function maskSecrets(s: string): string {
  let out = s;
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  out = out.replace(
    new RegExp(String.raw`${NAME_START}(--[\w-]+)([ \t]+)(?!-)(?:${VALUE})`, "g"),
    (m, name: string, sp: string) => (hasSecretWord(name) ? `${name}${sp}${MASK}` : m),
  );
  out = maskAssignments(out);
  return out
    .replace(/\bsk-[A-Za-z0-9_-]{10,}/g, MASK)
    .replace(/\bgh[pousr]_[A-Za-z0-9]{10,}/g, MASK)
    .replace(/\bgithub_pat_[A-Za-z0-9_]{10,}/g, MASK)
    .replace(/\bxox[abprs]-[A-Za-z0-9-]{8,}/g, MASK)
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, MASK);
}
