export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_WINDOW_MS = 900_000;
export const LOGIN_TRACKED_IPS = 1000;

// Failure timestamps (ms, UTC) per IP.
export type LoginFailures = Record<string, number[]>;

// The IP key is attacker-influenced, so never index the record with a bare lookup:
// "constructor" or "__proto__" would hit Object.prototype.
function failuresOf(f: LoginFailures, ip: string): number[] {
  return Object.hasOwn(f, ip) ? (f[ip] as number[]) : [];
}

export function loginLocked(
  f: LoginFailures,
  ip: string,
  now: number,
): { locked: false } | { locked: true; retryAfterMs: number } {
  const recent = failuresOf(f, ip).filter((t) => now - t < LOGIN_WINDOW_MS);
  if (recent.length < LOGIN_MAX_FAILURES) return { locked: false };
  // The lock lifts once enough old failures age out, i.e. when the failure that
  // makes the count reach the limit leaves the window.
  const pivot = recent[recent.length - LOGIN_MAX_FAILURES] as number;
  return { locked: true, retryAfterMs: pivot + LOGIN_WINDOW_MS - now };
}

export function recordLoginFailure(f: LoginFailures, ip: string, now: number): LoginFailures {
  const out: LoginFailures = Object.create(null);
  for (const [key, times] of Object.entries(f)) {
    const kept = times.filter((t) => now - t < LOGIN_WINDOW_MS);
    if (kept.length > 0) out[key] = kept;
  }
  // Only the latest LOGIN_MAX_FAILURES matter for the lock; older ones would just bloat storage.
  out[ip] = [...failuresOf(out, ip), now].slice(-LOGIN_MAX_FAILURES);
  const keys = Object.keys(out);
  if (keys.length > LOGIN_TRACKED_IPS) {
    const latest = (k: string) => (out[k] as number[]).at(-1) as number;
    keys.sort((a, b) => latest(a) - latest(b));
    for (const k of keys.slice(0, keys.length - LOGIN_TRACKED_IPS)) delete out[k];
  }
  return out;
}

export function clearLoginFailures(f: LoginFailures, ip: string): LoginFailures {
  const out: LoginFailures = Object.create(null);
  for (const [key, times] of Object.entries(f)) {
    if (key !== ip) out[key] = times;
  }
  return out;
}
