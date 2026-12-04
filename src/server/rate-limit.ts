export interface RateLimitBindingLike {
  limit(input: { key: string }): Promise<{ success: boolean }>;
}

/**
 * Fixed-window in-process rate limiter matching Cloudflare Worker ratelimit bindings (`{ limit({ key }) }`).
 */
export class MemoryRateLimiter implements RateLimitBindingLike {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    readonly maxRequests: number,
    readonly periodSeconds: number,
    private readonly now: () => number = Date.now,
  ) {
    const intervalMs = Math.max(10_000, periodSeconds * 1000);
    this.timer = setInterval(() => this.prune(), intervalMs);
    this.timer.unref?.();
  }

  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    const at = this.now();
    const windowMs = this.periodSeconds * 1000;
    const entry = this.buckets.get(key);
    if (!entry || entry.resetAt <= at) {
      if (this.buckets.size >= 50_000) this.prune();
      this.buckets.set(key, { count: 1, resetAt: at + windowMs });
      return { success: true };
    }
    if (entry.count >= this.maxRequests) {
      return { success: false };
    }
    entry.count++;
    return { success: true };
  }

  prune(): void {
    const at = this.now();
    for (const [k, v] of this.buckets) {
      if (v.resetAt <= at) this.buckets.delete(k);
    }
  }

  close(): void {
    clearInterval(this.timer);
    this.buckets.clear();
  }
}

export function defaultRateLimits(now: () => number = Date.now) {
  return {
    AUTH_LIMIT: new MemoryRateLimiter(20, 60, now),
    SEARCH_LIMIT: new MemoryRateLimiter(30, 60, now),
    MCP_LIMIT: new MemoryRateLimiter(60, 60, now),
  };
}
