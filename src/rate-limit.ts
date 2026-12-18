// Token bucket with an adaptive penalty ("heat").
// Normal traffic spends one token per action. A burst that finds the bucket
// empty adds heat. Heat lowers the bucket size and refill speed for a while,
// so repeat flooders get stricter limits without slowing normal users.

export class TokenBucket {
  private tokens: number;
  private capacity: number;
  private refillPerMs: number;
  private last: number;

  constructor(capacity: number, refillPerMs: number, now = Date.now()) {
    this.capacity = Math.max(0, capacity);
    this.refillPerMs = Math.max(0, refillPerMs);
    this.tokens = this.capacity;
    this.last = now;
  }

  update(capacity: number, refillPerMs: number, now = Date.now()): void {
    this.refill(now);
    const nextCapacity = Math.max(0, capacity);
    // Raising a live limit grants the new burst space at once.
    if (nextCapacity > this.capacity) this.tokens += nextCapacity - this.capacity;
    else this.tokens = Math.min(this.tokens, nextCapacity);
    this.capacity = nextCapacity;
    this.refillPerMs = Math.max(0, refillPerMs);
    this.tokens = Math.min(this.tokens, this.capacity);
  }

  take(now = Date.now(), cost = 1): boolean {
    this.refill(now);
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return true;
    }
    return false;
  }

  retryAfterMs(now = Date.now(), cost = 1): number {
    this.refill(now);
    if (this.tokens >= cost) return 0;
    if (this.refillPerMs <= 0) return 1000;
    return Math.max(1, Math.ceil((cost - this.tokens) / this.refillPerMs));
  }

  idleFor(now = Date.now()): number {
    return now - this.last;
  }

  private refill(now: number): void {
    if (now <= this.last) return;
    this.tokens = Math.min(this.capacity, this.tokens + (now - this.last) * this.refillPerMs);
    this.last = now;
  }
}

export interface AdaptiveResult {
  allowed: boolean;
  retryAfterMs: number;
  heat: number;
}

export interface RateLimiterOptions {
  max: number;
  windowMs: number;
}

/**
 * Per-key adaptive buckets. The key is a seat id or an IP address.
 * max and windowMs are read on each call so live admin settings apply at once.
 */
export class AdaptiveLimiter {
  private readonly buckets = new Map<string, TokenBucket>();
  private readonly heat = new Map<string, { value: number; last: number }>();
  private readonly maxKeys: number;
  private lastSweep = 0;

  constructor(maxKeys = 20_000) {
    this.maxKeys = maxKeys;
  }

  take(key: string, options: RateLimiterOptions, now = Date.now()): AdaptiveResult {
    this.prune(now);
    const factor = this.factorFor(key, now, options.windowMs);
    const capacity = Math.max(1, Math.floor(options.max / factor));
    const refillPerMs = options.max / options.windowMs / factor;

    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = new TokenBucket(capacity, refillPerMs, now);
      this.buckets.set(key, bucket);
    } else {
      bucket.update(capacity, refillPerMs, now);
    }

    if (bucket.take(now)) {
      return { allowed: true, retryAfterMs: 0, heat: this.heat.get(key)?.value ?? 0 };
    }

    const entry = this.heat.get(key);
    const heat = Math.min(6, (entry?.value ?? 0) + 1);
    this.heat.set(key, { value: heat, last: now });
    // Apply the new heat now, so the next try already sees the slower bucket.
    const nextFactor = 2 ** heat;
    bucket.update(
      Math.max(1, Math.floor(options.max / nextFactor)),
      options.max / options.windowMs / nextFactor,
      now
    );
    return { allowed: false, retryAfterMs: bucket.retryAfterMs(now), heat };
  }

  remove(key: string): void {
    this.buckets.delete(key);
    this.heat.delete(key);
  }

  private factorFor(key: string, now: number, windowMs: number): number {
    const entry = this.heat.get(key);
    if (!entry) return 1;
    // Quiet keys cool down and get their normal speed back.
    if (now - entry.last > Math.max(30_000, windowMs * 4)) {
      this.heat.delete(key);
      return 1;
    }
    return 2 ** entry.value;
  }

  private prune(now: number): void {
    if (this.buckets.size <= this.maxKeys) return;
    const staleAfter = 10 * 60 * 1000;
    // Run the full stale-entry scan at most once a minute. Between scans the
    // hard cap still holds by dropping the oldest key in constant time.
    if (now - this.lastSweep >= 60_000) {
      this.lastSweep = now;
      for (const [key, bucket] of this.buckets) {
        if (bucket.idleFor(now) > staleAfter) {
          this.buckets.delete(key);
          this.heat.delete(key);
        }
      }
    }
    while (this.buckets.size > this.maxKeys) {
      const oldest = this.buckets.keys().next();
      if (oldest.done) break;
      this.buckets.delete(oldest.value);
      this.heat.delete(oldest.value);
    }
  }
}
