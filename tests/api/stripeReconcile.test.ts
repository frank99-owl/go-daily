// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/cron/stripe-reconcile/route";

const m = vi.hoisted(() => ({
  sub: vi.fn(),
  session: vi.fn(),
  sync: vi.fn(),
  from: vi.fn(),
  clear: vi.fn(),
}));
vi.mock("@/lib/stripe/server", () => ({
  getStripeClient: () => ({
    subscriptions: { retrieve: m.sub },
    checkout: { sessions: { retrieve: m.session } },
  }),
}));
vi.mock("@/lib/stripe/syncSubscription", () => ({ syncSubscription: m.sync }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ from: m.from }) }));
const request = () =>
  new Request("https://go-daily.app/api/cron/stripe-reconcile", {
    headers: { authorization: "Bearer local-fixture" },
  });
function setup(linked: boolean) {
  m.from.mockImplementation((table: string) => {
    const chain = {
      not: () => chain,
      order: () => chain,
      select: () => chain,
      delete: () => {
        m.clear();
        return chain;
      },
      eq: () => chain,
      limit: async () => ({
        data:
          table === "subscriptions"
            ? linked
              ? [{ user_id: "user", stripe_subscription_id: "sub" }]
              : []
            : [{ user_id: "user", attempt_id: "attempt", session_id: "session" }],
        error: null,
      }),
    };
    return chain;
  });
}
describe("stripe reconciliation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("CRON_SECRET", "local-fixture");
    setup(true);
    m.session.mockResolvedValue({
      client_reference_id: "user",
      status: "complete",
      subscription: "sub",
      customer: "cus",
    });
    m.sub.mockResolvedValue({ id: "sub", customer: "cus" });
    m.sync.mockResolvedValue(true);
  });
  afterEach(() => vi.unstubAllEnvs());
  it("requires a configured cron secret and an authorized caller", async () => {
    expect((await GET(new Request(request().url))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(request())).status).toBe(401);
    expect(m.from).not.toHaveBeenCalled();
  });
  it("updates a linked subscription only once and clears the matching attempt", async () => {
    const r = await GET(request());
    expect(await r.json()).toEqual({ synced: 1, cleared: 1, failed: 0 });
    expect(m.sync).toHaveBeenCalledTimes(1);
    expect(m.clear).toHaveBeenCalledOnce();
  });
  it("recovers missing initial webhooks from completed checkouts", async () => {
    setup(false);
    expect((await GET(request())).status).toBe(200);
    expect(m.sync).toHaveBeenCalledWith(expect.anything(), { id: "sub", customer: "cus" }, "user");
    expect(m.clear).toHaveBeenCalledAfter(m.sync);
  });
  it("retries later when Stripe cannot confirm a payment", async () => {
    setup(false);
    m.sub.mockRejectedValue(new Error("network"));
    expect((await GET(request())).status).toBe(503);
    expect(m.clear).not.toHaveBeenCalled();
  });
  it("does not touch an open session", async () => {
    setup(false);
    m.session.mockResolvedValue({ client_reference_id: "user", status: "open" });
    expect((await GET(request())).status).toBe(200);
    expect(m.clear).not.toHaveBeenCalled();
    expect(m.sync).not.toHaveBeenCalled();
  });
});
