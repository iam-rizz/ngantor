interface Bucket {
  tokens: number;
  last: number;
}

export class RateLimiter {
  private readonly perSecond: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, Bucket>();

  constructor(opts: { perSecond: number; now: () => number }) {
    this.perSecond = opts.perSecond;
    this.now = opts.now;
  }

  allow(key: string): boolean {
    const t = this.now();
    this.sweep(t);
    const bucket = this.buckets.get(key) ?? { tokens: this.perSecond, last: t };
    const elapsed = Math.max(0, t - bucket.last);
    bucket.tokens = Math.min(this.perSecond, bucket.tokens + (elapsed * this.perSecond) / 1000);
    bucket.last = t;
    if (bucket.tokens < 1) {
      this.buckets.set(key, bucket);
      return false;
    }
    bucket.tokens -= 1;
    this.buckets.set(key, bucket);
    return true;
  }

  // Drop buckets that have refilled completely so the map cannot grow without bound.
  private sweep(t: number): void {
    for (const [key, b] of this.buckets) {
      const tokens = b.tokens + (Math.max(0, t - b.last) * this.perSecond) / 1000;
      if (tokens >= this.perSecond) this.buckets.delete(key);
    }
  }
}
