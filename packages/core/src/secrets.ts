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

const valueRe = new RegExp(VALUE, "y");

const notEol = (c: string) => c !== "\n" && c !== "\r";

// Every scan below is consumed by its caller, so masking stays linear.
// Scans a quoted string from its opening quote; a backslash escapes the next character so JSON
// `"abc\"def"` is read whole. Returns the index of the closing quote, or of the line end if unterminated.
const scanQuoted = (s: string, start: number): number => {
  const q = s[start];
  let j = start + 1;
  while (j < s.length && s[j] !== q && notEol(s[j] as string)) j += s[j] === "\\" ? 2 : 1;
  return Math.min(j, s.length);
};

const AUTH_SCHEME = /(?:bearer|basic|token|digest)[ \t]/iy;

// End of the secret value that starts at `start`, or -1 when there is none. `header` is for
// `Name: value` forms, where the value may hold spaces (`X-Auth-Token: Bearer abc`); `enclosing` is the
// quote around the whole `Name: value` argument (`-H "X-Api-Key: abc"`), the only quote that ends it.
function valueEnd(s: string, start: number, header: boolean, enclosing: string | null): number {
  const c = s[start];
  if (c === undefined || !notEol(c)) return -1;
  if (c === '"' || c === "'") {
    const close = scanQuoted(s, start);
    // An unterminated quote hides the rest of its line rather than leaking it.
    if (s[close] !== c) return close;
    // A value closed right before a delimiter ends there, so compact JSON keeps its next keys.
    const after = s[close + 1];
    if (after === undefined || /[,}\]\s]/.test(after)) return close + 1;
    valueRe.lastIndex = close + 1;
    return valueRe.exec(s) ? valueRe.lastIndex : close + 1;
  }
  AUTH_SCHEME.lastIndex = start;
  if (header || AUTH_SCHEME.test(s)) {
    // Inside a double-quoted shell argument, \" is part of the value, not its end.
    let j = start;
    while (j < s.length && s[j] !== enclosing && notEol(s[j] as string)) {
      j += enclosing === '"' && s[j] === "\\" ? 2 : 1;
    }
    return Math.min(j, s.length);
  }
  valueRe.lastIndex = start;
  return valueRe.exec(s) ? valueRe.lastIndex : -1;
}

const BLOCK_INDICATOR = /[|>][+-]?[ \t]*(?=[\r\n]|$)/y;

const lineEnd = (s: string, from: number): number => {
  let j = from;
  while (j < s.length && notEol(s[j] as string)) j++;
  return j;
};

const indentOf = (s: string, lineStart: number): number => {
  let j = lineStart;
  while (s[j] === " " || s[j] === "\t") j++;
  return j - lineStart;
};

// Start of the line after the one ending at `eol` (past \r\n or \n), or s.length.
const nextLine = (s: string, eol: number): number => {
  if (s[eol] === "\r" && s[eol + 1] === "\n") return eol + 2;
  return Math.min(eol + 1, s.length);
};

// End of a secret whose value is not on the key's own line, or -1 when there is none. `pos` is the
// value start; `keyIndent` is the indentation of the key's line. Each line is visited once.
function nextLineEnd(s: string, pos: number, keyIndent: number): number {
  const c = s[pos];
  if (c !== undefined && notEol(c)) {
    BLOCK_INDICATOR.lastIndex = pos;
    const ind = BLOCK_INDICATOR.exec(s);
    if (!ind) return -1;
    // YAML block scalar: the value is every following line indented deeper than the key.
    let end = pos + ind[0].length;
    for (let ls = nextLine(s, end); ls < s.length; ) {
      const eol = lineEnd(s, ls);
      if (s.slice(ls, eol).trim() !== "") {
        if (indentOf(s, ls) <= keyIndent) break;
        end = eol;
      }
      ls = nextLine(s, eol);
    }
    return end;
  }
  // Empty value: the secret is the next non-empty line.
  for (let ls = nextLine(s, pos); ls < s.length; ) {
    const eol = lineEnd(s, ls);
    if (s.slice(ls, eol).trim() !== "") return eol;
    ls = nextLine(s, eol);
  }
  return -1;
}

// Only the name and separator are consumed per match, so a non-secret name (like "https:") does not
// swallow a secret that follows inside its value. The optional quote after the name covers JSON keys.
function maskAssignments(s: string): string {
  const head = new RegExp(String.raw`${NAME_START}([\w-]+)(["']?)[ \t]*([=:])[ \t]*`, "g");
  let out = "";
  let last = 0;
  for (let m = head.exec(s); m !== null; m = head.exec(s)) {
    const name = m[1] as string;
    if (!hasSecretWord(name)) continue;
    const before = m[2] === "" ? s[m.index - 1] : undefined;
    const enclosing = before === '"' || before === "'" ? before : null;
    const at = s[head.lastIndex];
    BLOCK_INDICATOR.lastIndex = head.lastIndex;
    const offLine = at === undefined || !notEol(at) || BLOCK_INDICATOR.test(s);
    let end: number;
    if (offLine) {
      const lineStart = s.lastIndexOf("\n", m.index - 1) + 1;
      end = nextLineEnd(s, head.lastIndex, indentOf(s, lineStart));
    } else {
      end = valueEnd(s, head.lastIndex, m[3] === ":", enclosing);
    }
    if (end === -1) continue;
    out += `${s.slice(last, m.index)}${name}${m[2]}${m[3] === "=" ? "=" : ": "}${MASK}`;
    last = head.lastIndex = end;
  }
  return out + s.slice(last);
}

function maskFlags(s: string): string {
  const head = new RegExp(String.raw`${NAME_START}(--[\w-]+)([ \t]+)(?![-\s])`, "g");
  let out = "";
  let last = 0;
  for (let m = head.exec(s); m !== null; m = head.exec(s)) {
    const name = m[1] as string;
    if (!hasSecretWord(name)) continue;
    const end = valueEnd(s, head.lastIndex, false, null);
    if (end === -1) continue;
    out += `${s.slice(last, m.index)}${name}${m[2]}${MASK}`;
    last = head.lastIndex = end;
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
  out = maskFlags(out);
  out = maskAssignments(out);
  return out
    .replace(/\bsk-[A-Za-z0-9_-]{10,}/g, MASK)
    .replace(/\bgh[pousr]_[A-Za-z0-9]{10,}/g, MASK)
    .replace(/\bgithub_pat_[A-Za-z0-9_]{10,}/g, MASK)
    .replace(/\bxox[abprs]-[A-Za-z0-9-]{8,}/g, MASK)
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, MASK);
}
