import { Redis } from "@upstash/redis";

import { createApiResponse } from "@/lib/apiHeaders";

/**
 * Rate-limiter abstraction.
 *
 * - MemoryRateLimiter for dev / single-instance deployments.
 * - Production multi-instance deployments should switch to an external persistent
 *   implementation (Upstash / KV / Redis etc.).
 *   Must get Frank's approval before connecting — do not configure third-party
 *   services on your own.
 */

type LimitKeys = string | readonly [string, string];

export interface RateLimiter {
  /** Consume in order, stopping at the first exhausted bucket. */
  isLimited(keys: LimitKeys): boolean | Promise<boolean>;
}

const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_REQUESTS = 10;

export class RateLimiterConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RateLimiterConfigurationError";
  }
}

export function isRateLimiterConfigurationError(
  error: unknown,
): error is RateLimiterConfigurationError {
  return error instanceof Error && error.name === "RateLimiterConfigurationError";
}

// Preserve the sequential checks: even a rejection at the second bucket
// counts against the first. Never create a second bucket after an IP denial.
const RATE_LIMIT_SCRIPT = `
local now = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local max_requests = tonumber(ARGV[3])
local member = ARGV[4]
local window_start = now - window_ms

for i = 1, #KEYS do
  local key = KEYS[i]
  redis.call("ZREMRANGEBYSCORE", key, 0, window_start)
  local count = redis.call("ZCARD", key)

  if count >= max_requests then
    redis.call("PEXPIRE", key, window_ms)
    return 1
  end

  redis.call("ZADD", key, now, member)
  redis.call("PEXPIRE", key, window_ms)
end

return 0
`;

/** Simple per-process in-memory sliding-window rate limiter.
 *  NOT suitable for production multi-instance deployments. */
export class MemoryRateLimiter implements RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private windowMs: number,
    private maxRequests: number,
    private maxEntries = 50_000,
  ) {
    if (typeof setInterval !== "undefined") {
      const interval = setInterval(
        () => {
          const windowStart = Date.now() - this.windowMs;
          for (const [k, timestamps] of this.hits) {
            if (timestamps.every((t) => t <= windowStart)) {
              this.hits.delete(k);
            }
          }
        },
        Math.max(this.windowMs, 10000),
      );
      if (interval.unref) interval.unref();
    }
  }

  isLimited(keys: LimitKeys): boolean {
    const now = Date.now();
    if (typeof keys === "string") return this.consume(keys, now);
    return keys.some((key) => this.consume(key, now));
  }

  private consume(key: string, now: number): boolean {
    const windowStart = now - this.windowMs;

    if (!this.hits.has(key) && this.hits.size >= this.maxEntries) {
      // Only a new bucket needs room. Never evict the key being checked.
      const oldest = this.hits.keys().next().value;
      if (oldest) this.hits.delete(oldest);
    }

    const prev = (this.hits.get(key) ?? []).filter((t) => t > windowStart);
    if (prev.length >= this.maxRequests) {
      this.hits.set(key, prev);
      return true;
    }
    prev.push(now);
    this.hits.set(key, prev);
    return false;
  }
}

/** Upstash Redis-backed sliding-window rate limiter.
 *  Suitable for production multi-instance deployments. */
export class UpstashRateLimiter implements RateLimiter {
  private redis: Redis;
  private script: { exec(keys: string[], args: string[]): Promise<number> };

  constructor(
    private windowMs: number,
    private maxRequests: number,
    url: string,
    token: string,
  ) {
    this.redis = new Redis({
      url,
      token,
    });
    this.script = this.redis.createScript<number>(RATE_LIMIT_SCRIPT);
  }

  async isLimited(keys: LimitKeys): Promise<boolean> {
    const now = Date.now();
    const redisKeys = (typeof keys === "string" ? [keys] : keys).map((key) => `ratelimit:${key}`);
    const limited = await this.script.exec(redisKeys, [
      String(now),
      String(this.windowMs),
      String(this.maxRequests),
      `${now}-${Math.random()}`,
    ]);

    // Only an explicit 0 is an allow. Unexpected provider replies must
    // follow the same outage policy as transport failures.
    if (limited !== 0 && limited !== 1) throw new Error("Unexpected rate limiter response");
    return limited === 1;
  }
}

/**
 * Check rate limit with standardized error handling.
 * Returns a 429/503 Response if limited or misconfigured, null if allowed.
 * Critical routes set failOpen to false to block requests on a backend outage.
 */
export async function checkRateLimit(
  limiter: RateLimiter,
  keys: LimitKeys,
  context: string,
  { failOpen = true }: { failOpen?: boolean } = {},
): Promise<Response | null> {
  try {
    if (await limiter.isLimited(keys)) {
      return createApiResponse({ error: "Too many requests, slow down." }, { status: 429 });
    }
  } catch (err) {
    // Keys can identify visitors and provider diagnostics can contain request data.
    if (isRateLimiterConfigurationError(err)) {
      console.error(`${context} rate limiter unavailable`);
      return createApiResponse({ error: "Rate limiter unavailable." }, { status: 503 });
    }
    if (failOpen) {
      console.warn(`${context} rate limiter failed open`);
    } else {
      console.error(`${context} rate limiter failed closed`);
      return createApiResponse({ error: "Rate limiter unavailable." }, { status: 503 });
    }
  }
  return null;
}

export function createRateLimiter(): RateLimiter {
  const windowMs = Number(process.env.RATE_LIMIT_WINDOW_MS) || DEFAULT_WINDOW_MS;
  const maxRequests = Number(process.env.RATE_LIMIT_MAX) || DEFAULT_MAX_REQUESTS;

  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL;
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (upstashUrl && upstashToken) {
    return new UpstashRateLimiter(windowMs, maxRequests, upstashUrl, upstashToken);
  }

  if (process.env.NODE_ENV === "production") {
    // Fail on first actual use, not at import time — allows `next build`
    // to complete without env vars (build-time page-data collection).
    return {
      isLimited() {
        throw new RateLimiterConfigurationError(
          "CRITICAL: Upstash Redis is missing in production. Refusing to start without distributed rate limiting.",
        );
      },
    };
  }

  return new MemoryRateLimiter(windowMs, maxRequests);
}
