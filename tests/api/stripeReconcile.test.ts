// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/cron/stripe-reconcile/route";

const m = vi.hoisted(() => ({
  sub: vi.fn(),
  session: vi.fn(),
  current: vi.fn(),
  save: vi.fn(),
  filter: vi.fn(),
  from: vi.fn(),
  clear: vi.fn(),
}));
vi.mock("@/lib/stripe/server", () => ({
  inferPlanFromPriceId: (id: string) => (id === "pro" ? "pro_monthly" : null),
  getProPriceId: () => "pro",
  getStripeClient: () => ({
    subscriptions: { retrieve: m.sub },
    checkout: { sessions: { retrieve: m.session } },
  }),
}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ from: m.from }) }));
const linkedRow = {
  user_id: "user",
  stripe_subscription_id: "sub",
  stripe_customer_id: "cus",
  status: "active",
  updated_at: "2026-01-01T00:00:00.000Z",
};
const subscription = {
  id: "sub",
  customer: "cus",
  status: "active",
  metadata: { user_id: "user" },
  items: { data: [{ price: { id: "pro" } }] },
};
const request = () =>
  new Request("https://go-daily.app/api/cron/stripe-reconcile", {
    headers: { authorization: "Bearer local-fixture" },
  });
function setup(linked: boolean) {
  m.current.mockResolvedValue({ data: linked ? linkedRow : null, error: null });
  m.from.mockImplementation((table: string) => {
    const chain = {
      not: () => chain,
      order: () => chain,
      select: () => chain,
      delete: () => {
        m.clear();
        return chain;
      },
      eq: (key: string, value: string) => {
        m.filter(table, key, value);
        return chain;
      },
      maybeSingle: m.current,
      insert: m.save,
      update: (row: unknown) => {
        m.save(row);
        return chain;
      },
      single: async () => ({ error: null }),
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
    m.sub.mockResolvedValue(subscription);
    m.save.mockResolvedValue({ error: null });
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
    expect(m.sub).toHaveBeenCalledOnce();
    expect(m.save).toHaveBeenCalledOnce();
    expect(m.current).toHaveBeenCalledOnce();
    expect(m.current).toHaveBeenCalledBefore(m.sub);
    expect(m.filter).toHaveBeenCalledWith("subscriptions", "updated_at", linkedRow.updated_at);
    expect(m.clear).toHaveBeenCalledOnce();
  });
  it("recovers missing initial webhooks from completed checkouts", async () => {
    setup(false);
    expect((await GET(request())).status).toBe(200);
    expect(m.save).toHaveBeenCalledWith(
      expect.objectContaining({ stripe_subscription_id: "sub", user_id: "user" }),
    );
    expect(m.clear).toHaveBeenCalledAfter(m.save);
  });
  it("clears only the completed attempt when both subscriptions are terminal", async () => {
    setup(false);
    m.current.mockResolvedValue({
      data: { ...linkedRow, stripe_subscription_id: "previous", status: "canceled" },
      error: null,
    });
    m.sub.mockResolvedValue({ ...subscription, status: "incomplete_expired" });
    const r = await GET(request());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ synced: 0, cleared: 1, failed: 0 });
    expect(m.save).not.toHaveBeenCalled();
    expect(m.clear).toHaveBeenCalledOnce();
    expect(m.filter).toHaveBeenCalledWith("stripe_checkout_attempts", "user_id", "user");
    expect(m.filter).toHaveBeenCalledWith("stripe_checkout_attempts", "attempt_id", "attempt");
  });
  it.each([
    ["an active link", { status: "active" }, {}],
    ["a different local customer", { stripe_customer_id: "other" }, {}],
    ["a different Stripe customer", {}, { customer: "other" }],
    ["a different subscription ID", {}, { id: "other" }],
    ["a different subscription owner", {}, { metadata: { user_id: "other" } }],
    ["an unrecognized price", {}, { items: { data: [{ price: { id: "other" } }] } }],
  ])("keeps the attempt for %s", async (_reason, local, remote) => {
    setup(false);
    m.current.mockResolvedValue({
      data: { ...linkedRow, stripe_subscription_id: "previous", status: "canceled", ...local },
      error: null,
    });
    m.sub.mockResolvedValue({ ...subscription, status: "canceled", ...remote });
    expect((await GET(request())).status).toBe(503);
    expect(m.save).not.toHaveBeenCalled();
    expect(m.clear).not.toHaveBeenCalled();
  });
  it("keeps the attempt when the user was deleted before the first write", async () => {
    setup(false);
    m.save.mockResolvedValue({ error: { code: "23503", message: "foreign key violation" } });
    expect((await GET(request())).status).toBe(503);
    expect(m.clear).not.toHaveBeenCalled();
  });
  it.each([
    ["a customer lookup error", { data: null, error: { message: "lookup failed" } }],
    ["a concurrent insert", { data: { user_id: "user" }, error: null }],
    ["another user's customer", { data: { user_id: "other" }, error: null }],
  ])("keeps the first checkout attempt after %s", async (_reason, result) => {
    setup(false);
    m.current.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce(result);
    expect((await GET(request())).status).toBe(503);
    expect(m.filter).toHaveBeenCalledWith("subscriptions", "stripe_customer_id", "cus");
    expect(m.save).not.toHaveBeenCalled();
    expect(m.clear).not.toHaveBeenCalled();
  });
  it("checks the customer even when the link was already synced", async () => {
    m.session.mockResolvedValue({
      client_reference_id: "user",
      status: "complete",
      subscription: "sub",
      customer: "other",
    });
    expect((await GET(request())).status).toBe(503);
    expect(m.sub).toHaveBeenCalledOnce();
    expect(m.clear).not.toHaveBeenCalled();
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
    expect(m.sub).not.toHaveBeenCalled();
  });
});
