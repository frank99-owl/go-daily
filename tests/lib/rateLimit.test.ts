/**
 * @vitest-environment node
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import {
  checkRateLimit,
  createRateLimiter,
  isRateLimiterConfigurationError,
  MemoryRateLimiter,
  RateLimiterConfigurationError,
  UpstashRateLimiter,
} from "@/lib/rateLimit";

const scriptCalls = vi.hoisted(() => vi.fn());

vi.mock("@upstash/redis", () => {
  return {
    Redis: vi.fn().mockImplementation(function () {
      let mockCount = 0;
      return {
        createScript: vi.fn(() => ({
          exec: vi.fn(async (keys: string[], args: string[]) => {
            const override = scriptCalls(keys);
            if (override !== undefined) return override;
            const maxRequests = Number(args[2]);
            const limited = mockCount >= maxRequests;
            if (!limited) mockCount++;
            return limited ? 1 : 0;
          }),
        })),
      };
    }),
  };
});

describe("rateLimit", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    process.env = originalEnv;
  });

  describe("createRateLimiter factory", () => {
    it("returns MemoryRateLimiter by default", () => {
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;
      const limiter = createRateLimiter();
      expect(limiter).toBeInstanceOf(MemoryRateLimiter);
    });

    it("returns UpstashRateLimiter when Upstash ENV vars are set", () => {
      process.env.UPSTASH_REDIS_REST_URL = "https://mock-upstash.example.com";
      process.env.UPSTASH_REDIS_REST_TOKEN = "mock-token";
      const limiter = createRateLimiter();
      expect(limiter).toBeInstanceOf(UpstashRateLimiter);
    });

    it("throws a recognizable configuration error in production without Upstash", () => {
      vi.stubEnv("NODE_ENV", "production");
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;

      const limiter = createRateLimiter();

      expect(() => limiter.isLimited("test-ip")).toThrow(
        "CRITICAL: Upstash Redis is missing in production.",
      );
      try {
        limiter.isLimited("test-ip");
      } catch (error) {
        expect(isRateLimiterConfigurationError(error)).toBe(true);
      }
    });
  });

  it("stops at the first exhausted bucket and reopens at the window boundary", () => {
    vi.useFakeTimers();
    const limiter = new MemoryRateLimiter(1000, 1);
    expect(limiter.isLimited(["ip", "first"])).toBe(false);
    expect(limiter.isLimited(["ip", "other"])).toBe(true);
    expect(limiter.isLimited("other")).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(limiter.isLimited(["ip", "first"])).toBe(false);
  });

  it("charges the first bucket even when the second rejects the request", () => {
    const limiter = new MemoryRateLimiter(60_000, 1);
    expect(limiter.isLimited("puzzle")).toBe(false);
    expect(limiter.isLimited(["ip", "puzzle"])).toBe(true);
    expect(limiter.isLimited("ip")).toBe(true);
  });

  it("does not evict an active IP when the memory cache is full", () => {
    const limiter = new MemoryRateLimiter(60_000, 1, 2);
    expect(limiter.isLimited(["ip", "puzzle"])).toBe(false);
    expect(limiter.isLimited(["ip", "other"])).toBe(true);
  });

  it.each([
    { configured: true, failOpen: true, status: undefined },
    { configured: true, failOpen: false, status: 503 },
    { configured: false, failOpen: true, status: 503 },
  ])(
    "keeps request and provider details out of limiter logs ($configured, $failOpen)",
    async ({ configured, failOpen, status }) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const limiter = {
        isLimited: async () => {
          throw configured
            ? new Error("provider details")
            : new RateLimiterConfigurationError("provider details");
        },
      };
      const res = await checkRateLimit(limiter, ["visitor marker", "account marker"], "[test]", {
        failOpen,
      });
      expect(res?.status).toBe(status);
      const logged = [...warn.mock.calls, ...error.mock.calls];
      expect(logged.length).toBeGreaterThan(0);
      expect(logged.flat().map(String).join(" ")).not.toMatch(
        /visitor marker|account marker|provider details/,
      );
      expect(logged[0]).toEqual([expect.stringMatching(/^\[test\] rate limiter/)]);
    },
  );

  describe("UpstashRateLimiter", () => {
    it("treats an unexpected script result as a backend error", async () => {
      const limiter = new UpstashRateLimiter(60_000, 1, "https://mock.com", "token");
      scriptCalls.mockReturnValueOnce(null);
      await expect(limiter.isLimited("ip")).rejects.toThrow("Unexpected rate limiter response");
    });

    it("checks the original IP and puzzle keys in order in one script call", async () => {
      scriptCalls.mockClear();
      const limiter = new UpstashRateLimiter(60_000, 1, "https://mock.com", "token");
      const keys = ["ip:puzzle-attempt", "ip:puzzle-attempt:p-00004"] as const;
      expect(await limiter.isLimited(keys)).toBe(false);
      expect(scriptCalls.mock.calls).toEqual([
        [["ratelimit:ip:puzzle-attempt", "ratelimit:ip:puzzle-attempt:p-00004"]],
      ]);
      expect(await limiter.isLimited(keys)).toBe(true);
    });

    it("returns true when max requests exceeded, false otherwise", async () => {
      const limiter = new UpstashRateLimiter(60000, 2, "https://mock.com", "token");

      const res1 = await limiter.isLimited("test-ip");
      expect(res1).toBe(false); // Count = 1

      const res2 = await limiter.isLimited("test-ip");
      expect(res2).toBe(false); // Count = 2

      const res3 = await limiter.isLimited("test-ip");
      expect(res3).toBe(true); // Count = 3 > maxRequests (2)
    });
  });
});
