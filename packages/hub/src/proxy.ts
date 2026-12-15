interface Addr {
  v: 4 | 6;
  n: bigint;
}

interface Range {
  v: 4 | 6;
  base: bigint;
  bits: number;
}

export interface TrustedProxies {
  readonly ranges: readonly Range[];
}

export interface ClientInfo {
  ip: string | null;
  secure: boolean;
  loopback: boolean;
}

const PROXY_HEADERS = ["x-forwarded-for", "x-forwarded-proto", "x-real-ip", "forwarded"];

function parseV4(s: string): bigint | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  let n = 0n;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const x = Number(p);
    if (x > 255) return null;
    n = (n << 8n) | BigInt(x);
  }
  return n;
}

function parseV6(s: string): bigint | null {
  if (!/^[0-9a-fA-F:.]+$/.test(s)) return null;
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    const items = part.split(":");
    for (let i = 0; i < items.length; i++) {
      const item = items[i] as string;
      if (item.includes(".")) {
        if (i !== items.length - 1) return null;
        const v4 = parseV4(item);
        if (v4 === null) return null;
        out.push(Number(v4 >> 16n), Number(v4 & 0xffffn));
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(item)) return null;
        out.push(Number.parseInt(item, 16));
      }
    }
    return out;
  };
  const head = toGroups(halves[0] as string);
  if (!head) return null;
  let groups: number[];
  if (halves.length === 2) {
    const tail = toGroups(halves[1] as string);
    if (!tail) return null;
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null;
    groups = [...head, ...new Array<number>(fill).fill(0), ...tail];
  } else {
    if (head.length !== 8) return null;
    groups = head;
  }
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(g), 0n);
}

function parseAddr(raw: string): Addr | null {
  const s = raw.trim();
  if (s === "") return null;
  if (s.includes(":")) {
    const n = parseV6(s);
    if (n === null) return null;
    if (n >> 32n === 0xffffn) return { v: 4, n: n & 0xffffffffn };
    return { v: 6, n };
  }
  const n = parseV4(s);
  return n === null ? null : { v: 4, n };
}

function formatV4(n: bigint): string {
  return [24n, 16n, 8n, 0n].map((shift) => Number((n >> shift) & 0xffn)).join(".");
}

// RFC 5952: lower case, no leading zeros, the first longest run of two or more zero groups as "::".
function formatV6(n: bigint): string {
  const groups = Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(112 - 16 * i)) & 0xffffn));
  let start = -1;
  let length = 1;
  for (let i = 0; i < groups.length; i++) {
    let end = i;
    while (groups[end] === 0) end++;
    if (end - i > length) {
      start = i;
      length = end - i;
    }
    if (end > i) i = end;
  }
  const hex = (part: number[]) => part.map((g) => g.toString(16)).join(":");
  if (start === -1) return hex(groups);
  return `${hex(groups.slice(0, start))}::${hex(groups.slice(start + length))}`;
}

// The address is a key (login lock, Hermes origin), so each client needs exactly one spelling.
const canonical = (a: Addr): string => (a.v === 4 ? formatV4(a.n) : formatV6(a.n));

function parseRange(entry: string): Range | null {
  const slash = entry.indexOf("/");
  const addrPart = slash === -1 ? entry : entry.slice(0, slash);
  const addr = parseAddr(addrPart);
  if (!addr) return null;
  const max = addr.v === 4 ? 32 : 128;
  let bits = max;
  if (slash !== -1) {
    const bitsPart = entry.slice(slash + 1);
    if (!/^\d{1,3}$/.test(bitsPart)) return null;
    bits = Number(bitsPart);
    // an IPv4-mapped IPv6 address was normalized to v4, so its prefix shrinks by 96
    if (addr.v === 4 && addrPart.includes(":")) bits -= 96;
    if (bits < 0 || bits > max) return null;
  }
  const hostBits = BigInt(max - bits);
  return { v: addr.v, base: (addr.n >> hostBits) << hostBits, bits };
}

export function parseTrustedProxies(
  raw: string | undefined,
): { ok: true; proxies: TrustedProxies } | { ok: false; bad: string } {
  const ranges: Range[] = [];
  for (const part of (raw ?? "").split(",")) {
    const entry = part.trim();
    if (entry === "") continue;
    const r = parseRange(entry);
    if (!r) return { ok: false, bad: entry };
    ranges.push(r);
  }
  return { ok: true, proxies: { ranges } };
}

function inRanges(a: Addr, proxies: TrustedProxies): boolean {
  return proxies.ranges.some((r) => {
    if (r.v !== a.v) return false;
    const hostBits = BigInt((r.v === 4 ? 32 : 128) - r.bits);
    return (a.n >> hostBits) << hostBits === r.base;
  });
}

function isLoopback(a: Addr): boolean {
  return a.v === 4 ? a.n >> 24n === 127n : a.n === 1n;
}

export const PROXY_WARNING = (peer: string): string =>
  `warning: request from ${peer} carries proxy headers but the peer is not in NGANTOR_TRUSTED_PROXIES; treating it as remote. Set NGANTOR_TRUSTED_PROXIES to your proxy's address.`;

function clientFromForwarded(peer: string, headers: Headers, proxies: TrustedProxies): string {
  const entries = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter((e) => e !== "");
  if (entries.length === 0) return peer;
  for (let i = entries.length - 1; i >= 0; i--) {
    const raw = entries[i] as string;
    const a = parseAddr(raw);
    if (!a) return peer;
    if (!inRanges(a, proxies)) return canonical(a);
  }
  const first = entries[0] as string;
  const a = parseAddr(first);
  return a ? canonical(a) : peer;
}

export function resolveClient(
  peer: string | null,
  headers: Headers,
  proxies: TrustedProxies,
): ClientInfo & { untrustedProxy: boolean } {
  if (peer === null) return { ip: null, secure: false, loopback: false, untrustedProxy: false };
  const peerAddr = parseAddr(peer);
  const peerIp = peerAddr ? canonical(peerAddr) : peer;
  const trusted = peerAddr !== null && inRanges(peerAddr, proxies);

  if (!trusted) {
    const untrustedProxy = PROXY_HEADERS.some((h) => headers.has(h));
    const loopback = peerAddr !== null && isLoopback(peerAddr) && !untrustedProxy;
    return { ip: peerIp, secure: false, loopback, untrustedProxy };
  }

  const ip = clientFromForwarded(peerIp, headers, proxies);
  const ipAddr = parseAddr(ip);
  const proto = (headers.get("x-forwarded-proto") ?? "").split(",").pop()?.trim().toLowerCase();
  return {
    ip,
    secure: proto === "https",
    loopback: ipAddr !== null && isLoopback(ipAddr),
    untrustedProxy: false,
  };
}
