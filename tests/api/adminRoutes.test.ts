/**
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  createServiceClient: vi.fn(),
  getUser: vi.fn(),
  isLimited: vi.fn(),
  serviceFrom: vi.fn(),
  upsertGrant: vi.fn(),
  deleteEq: vi.fn(),
}));

vi.mock("@/lib/rateLimit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rateLimit")>();
  return {
    ...actual,
    createRateLimiter: () => ({
      isLimited: mocks.isLimited,
    }),
  };
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createServerClient,
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: mocks.createServiceClient,
}));

import {
  DELETE as grantsDELETE,
  GET as grantsGET,
  POST as grantsPOST,
} from "@/app/api/admin/grants/route";
import { GET as opsGET } from "@/app/api/admin/ops/route";
import { GET as verifyGET, POST as verifyPOST } from "@/app/api/admin/verify/route";

const originalEnv = process.env;

function jsonRequest(path: string, body: unknown, headers: HeadersInit = {}) {
  return new Request(`https://go-daily.app${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://go-daily.app",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function deleteRequest(body: unknown, headers: HeadersInit = {}) {
  return new Request("https://go-daily.app/api/admin/grants", {
    method: "DELETE",
    headers: {
      "content-type": "application/json",
      origin: "https://go-daily.app",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function serviceClient() {
  const deleteChain = {
    eq: mocks.deleteEq,
  };
  const table = {
    upsert: mocks.upsertGrant,
    delete: vi.fn(() => deleteChain),
  };
  mocks.serviceFrom.mockReturnValue(table);
  return { from: mocks.serviceFrom };
}

function readQuery(result: QueryResult) {
  const q: Record<string, unknown> = {
    select: vi.fn(() => q),
    gte: vi.fn(() => q),
    order: vi.fn(() => q),
    limit: vi.fn(() => q),
    then: (resolve: (value: QueryResult) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return q;
}

type QueryResult = { data?: unknown; error?: { message: string } | null };

function opsServiceClient() {
  return {
    from: vi.fn((table: string) => {
      switch (table) {
        case "subscriptions":
          return readQuery({
            data: [
              { status: "active", current_period_end: "2999-01-01T00:00:00.000Z" },
              { status: "past_due", current_period_end: "2999-01-01T00:00:00.000Z" },
              { status: "past_due", current_period_end: "2000-01-01T00:00:00.000Z" },
            ],
            error: null,
          });
        case "coach_usage":
          return readQuery({
            data: [
              { user_id: "user-1", count: 2 },
              { user_id: "user-2", count: 3 },
            ],
            error: null,
          });
        case "attempts":
          return readQuery({ data: [{ id: 1 }, { id: 2 }], error: null });
        case "user_devices":
          return readQuery({ data: [{ device_id: "device-1" }], error: null });
        case "stripe_events":
          return readQuery({
            data: [
              {
                processed_at: null,
                processing_started_at: "2026-05-20T00:00:00.000Z",
                last_error: null,
              },
              { processed_at: null, processing_started_at: null, last_error: "boom" },
              {
                processed_at: "2026-05-20T00:00:00.000Z",
                processing_started_at: null,
                last_error: null,
              },
            ],
            error: null,
          });
        default:
          return readQuery({ data: [], error: null });
      }
    }),
  };
}

describe("admin routes", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    process.env = {
      ...originalEnv,
      ADMIN_EMAILS: "admin@example.com",
      ADMIN_USER_IDS: "user-admin",
      ADMIN_PIN: "long-random-admin-code",
    };
    mocks.isLimited.mockResolvedValue(false);
    mocks.getUser.mockResolvedValue({
      data: { user: { id: "user-admin", email: "admin@example.com" } },
      error: null,
    });
    mocks.createServerClient.mockResolvedValue({
      auth: { getUser: mocks.getUser },
    });
    mocks.createServiceClient.mockReturnValue(serviceClient());
    mocks.upsertGrant.mockResolvedValue({ error: null });
    mocks.deleteEq.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe("/api/admin/verify", () => {
    it("rejects cross-origin requests before auth lookup", async () => {
      const response = await verifyPOST(
        jsonRequest(
          "/api/admin/verify",
          { pin: "long-random-admin-code" },
          {
            origin: "https://evil.example",
          },
        ),
      );

      expect(response.status).toBe(403);
      expect(mocks.createServerClient).not.toHaveBeenCalled();
    });

    it("rate limits verification attempts before auth lookup", async () => {
      mocks.isLimited.mockResolvedValueOnce(true);

      const response = await verifyPOST(
        jsonRequest("/api/admin/verify", { pin: "long-random-admin-code" }),
      );

      expect(response.status).toBe(429);
      await expect(response.json()).resolves.toEqual({
        error: "Too many requests, slow down.",
      });
      expect(mocks.createServerClient).not.toHaveBeenCalled();
    });

    it("rejects weak server-side admin secrets", async () => {
      process.env.ADMIN_PIN = "123456";

      const response = await verifyPOST(jsonRequest("/api/admin/verify", { pin: "123456" }));

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({ error: "forbidden" });
    });

    it("returns the same opaque forbidden response when ADMIN_PIN is not configured", async () => {
      delete process.env.ADMIN_PIN;

      const response = await verifyPOST(
        jsonRequest("/api/admin/verify", { pin: "long-random-admin-code" }),
      );

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({ error: "forbidden" });
    });

    it("verifies the admin code for an allowed admin email", async () => {
      const response = await verifyPOST(
        jsonRequest("/api/admin/verify", { pin: "long-random-admin-code" }),
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ ok: true });
      expect(mocks.isLimited).toHaveBeenCalledWith("admin-verify");
      expect(mocks.isLimited).toHaveBeenCalledWith("admin-verify:user:user-admin");
    });

    it("rejects the wrong admin code", async () => {
      const response = await verifyPOST(
        jsonRequest("/api/admin/verify", { pin: "wrong-random-admin-code" }),
      );

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({ error: "invalid pin" });
    });

    it("GET reports admin status for an admin session", async () => {
      const response = await verifyGET(new Request("https://go-daily.app/api/admin/verify"));

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ isAdmin: true });
    });

    it("GET reports non-admin status without leaking details", async () => {
      mocks.getUser.mockResolvedValue({
        data: { user: { id: "user-regular", email: "user@example.com" } },
        error: null,
      });

      const response = await verifyGET(new Request("https://go-daily.app/api/admin/verify"));

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ isAdmin: false });
    });

    it("GET reports non-admin status for anonymous sessions", async () => {
      mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });

      const response = await verifyGET(new Request("https://go-daily.app/api/admin/verify"));

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ isAdmin: false });
    });

    it("GET rate limits by client IP", async () => {
      mocks.isLimited.mockResolvedValueOnce(true);

      const response = await verifyGET(new Request("https://go-daily.app/api/admin/verify"));

      expect(response.status).toBe(429);
      expect(mocks.createServerClient).not.toHaveBeenCalled();
    });
  });

  describe("/api/admin/grants", () => {
    it("keeps database messages out of grant responses and 5xx reporting", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const failure = { error: { message: "private grant detail" } };
      mocks.serviceFrom.mockReturnValueOnce(readQuery(failure));
      mocks.upsertGrant.mockResolvedValueOnce(failure);
      mocks.deleteEq.mockResolvedValueOnce(failure);
      const grant = { email: "user@example.com", days: 3 };
      try {
        const list = await grantsGET();
        const add = await grantsPOST(jsonRequest("/api/admin/grants", grant));
        const revoke = await grantsDELETE(deleteRequest({ email: grant.email }));
        for (const result of [list, add, revoke]) expect(result.status).toBe(500);
        expect(await list.json()).toEqual({ error: "grants_lookup_failed" });
        expect(await add.json()).toEqual({ error: "grant_save_failed" });
        expect(await revoke.json()).toEqual({ error: "grant_revoke_failed" });
        expect(JSON.stringify(log.mock.calls)).not.toContain(failure.error.message);
      } finally {
        log.mockRestore();
      }
    });

    it("rejects cross-origin grant writes before auth lookup", async () => {
      const response = await grantsPOST(
        jsonRequest(
          "/api/admin/grants",
          { email: "user@example.com", days: 30 },
          { origin: "https://evil.example" },
        ),
      );

      expect(response.status).toBe(403);
      expect(mocks.createServerClient).not.toHaveBeenCalled();
    });

    it("rejects oversized grant bodies before auth lookup", async () => {
      const response = await grantsPOST(
        jsonRequest("/api/admin/grants", {
          email: "user@example.com",
          days: 30,
          granted_by: "x".repeat(3_000),
        }),
      );

      expect(response.status).toBe(413);
      expect(mocks.createServerClient).not.toHaveBeenCalled();
    });

    it("validates and normalizes grant input before writing", async () => {
      const response = await grantsPOST(
        jsonRequest("/api/admin/grants", {
          email: "  User@Example.COM  ",
          days: 30,
          granted_by: "Frank",
        }),
      );

      expect(response.status).toBe(200);
      expect(mocks.upsertGrant).toHaveBeenCalledWith(
        expect.objectContaining({
          email: "user@example.com",
          granted_by: "Frank",
        }),
        { onConflict: "email" },
      );
    });

    it("rejects invalid grant emails", async () => {
      const response = await grantsPOST(
        jsonRequest("/api/admin/grants", { email: "not-an-email", days: 30 }),
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: "invalid_request" });
      expect(mocks.upsertGrant).not.toHaveBeenCalled();
    });

    it("validates and normalizes revoke input before deleting", async () => {
      const response = await grantsDELETE(deleteRequest({ email: " User@Example.COM " }));

      expect(response.status).toBe(200);
      expect(mocks.deleteEq).toHaveBeenCalledWith("email", "user@example.com");
    });
  });

  describe("/api/admin/ops", () => {
    it("returns a redacted operations summary for admin users", async () => {
      mocks.createServiceClient.mockReturnValue(opsServiceClient());

      const response = await opsGET();

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        content: {
          totalPuzzles: 3033,
          coachBasicEligibleCount: 3033,
          coachReadyApprovedCount: 2998,
          variationGroupCount: 0,
        },
        coach: {
          messagesLast30Days: 5,
          activeUsersLast30Days: 2,
        },
        stripe: {
          subscriptionsByStatus: {
            active: 1,
            past_due: 2,
          },
          pastDueWithinGrace: 1,
          pastDueExpired: 1,
        },
        webhooks: {
          recentStripeEvents: 3,
          inProgress: 1,
          failedOpen: 1,
        },
        sync: {
          attemptRowsLast7Days: 2,
          devicesSeenLast7Days: 1,
        },
      });
    });
  });
});
