/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createServiceClient: vi.fn(),
  createPortalSession: vi.fn(),
  constructEvent: vi.fn(),
  retrieveSubscription: vi.fn(),
  sendPaymentFailedEmail: vi.fn(),
  sendSubscriptionStartedEmail: vi.fn(),
  captureServerEvent: vi.fn(),
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: mocks.createServiceClient,
}));

vi.mock("@/lib/stripe/server", () => ({
  getStripeClient: () => ({
    billingPortal: { sessions: { create: mocks.createPortalSession } },
    webhooks: { constructEvent: mocks.constructEvent },
    subscriptions: { retrieve: mocks.retrieveSubscription },
  }),
  getProPriceId: (interval: string) => "price_" + interval,
  inferPlanFromPriceId: (priceId: string | null | undefined) =>
    priceId === "price_monthly" ? "pro_monthly" : null,
}));

vi.mock("@/lib/email", () => ({
  sendPaymentFailedEmail: mocks.sendPaymentFailedEmail,
  sendSubscriptionStartedEmail: mocks.sendSubscriptionStartedEmail,
}));

vi.mock("@/lib/posthog/server", () => ({
  captureServerEvent: mocks.captureServerEvent,
}));

import { POST } from "@/app/api/stripe/webhook/route";

type QueryResult = { data?: unknown; error?: { code?: string; message: string } | null };

function query(result: QueryResult) {
  const q: Record<string, unknown> = {
    insert: vi.fn(() => Promise.resolve(result)),
    single: vi.fn(() => Promise.resolve(result)),
    update: vi.fn(() => q),
    select: vi.fn(() => q),
    eq: vi.fn(() => q),
    is: vi.fn(() => q),
    lt: vi.fn(() => q),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
    then: (resolve: (value: QueryResult) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return q;
}

function request() {
  return new Request("https://go-daily.app/api/stripe/webhook", {
    method: "POST",
    headers: { "stripe-signature": "sig" },
    body: "{}",
  });
}

function makeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub_1",
    customer: "cus_1",
    metadata: {},
    status: "active",
    cancel_at_period_end: false,
    trial_end: null,
    items: {
      data: [
        {
          price: { id: "price_monthly", recurring: { interval: "month" } },
          current_period_end: 1_777_000_000,
        },
      ],
    },
    ...overrides,
  };
}

/** When the renewal invoice was created — the start of the period it bills. */
const RENEWAL_FAILED_AT = 1_780_000_000;

function makeInvoice(overrides: Record<string, unknown> = {}) {
  return {
    customer: "cus_1",
    parent: {
      type: "subscription_details",
      quote_details: null,
      subscription_details: { subscription: "sub_1", metadata: null },
    },
    amount_paid: 999,
    currency: "usd",
    ...overrides,
  };
}

describe("/api/stripe/webhook", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    delete process.env.NEXT_PUBLIC_SITE_URL;
    mocks.createPortalSession.mockResolvedValue({ url: "https://billing.stripe.test/session_1" });
    mocks.sendPaymentFailedEmail.mockResolvedValue({ sent: true, id: "email_1" });
    mocks.sendSubscriptionStartedEmail.mockResolvedValue({ sent: true, id: "email_2" });
  });

  it("does not claim events without a verified signature", async () => {
    const unsigned = new Request("https://go-daily.app/api/stripe/webhook", {
      method: "POST",
      body: "{}",
    });
    expect((await POST(unsigned)).status).toBe(400);
    mocks.constructEvent.mockImplementation(() => {
      throw new Error("invalid");
    });
    expect((await POST(request())).status).toBe(400);
    expect(mocks.createServiceClient).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "ignores metadata Pro for unknown prices, revoking a previous link if present (%s)",
    async (linked) => {
      const sub = makeSubscription({
        metadata: { user_id: "user_1", plan: "pro_monthly" },
        items: { data: [{ price: { id: "other" } }] },
      });
      mocks.constructEvent.mockReturnValue({
        id: "evt_price",
        type: "customer.subscription.updated",
        data: { object: sub },
      });
      mocks.retrieveSubscription.mockResolvedValue(sub);
      const subs = query({
        data: linked
          ? {
              user_id: "user_1",
              stripe_subscription_id: sub.id,
              status: "active",
              updated_at: "2026-01-01",
            }
          : null,
        error: null,
      });
      mocks.createServiceClient.mockReturnValue({
        from: (t: string) => (t === "subscriptions" ? subs : query({ error: null })),
      });
      expect((await POST(request())).status).toBe(200);
      if (linked)
        expect(subs.update).toHaveBeenCalledWith(
          expect.objectContaining({ status: "unrecognized_price", plan: "unknown" }),
        );
      else {
        expect(subs.update).not.toHaveBeenCalled();
        expect(subs.insert).not.toHaveBeenCalled();
      }
      expect(mocks.sendSubscriptionStartedEmail).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["owner", "user_2", "cus_1"],
    ["customer", "user_1", "other"],
    ["malformed customer", "user_1", {}],
  ])("rejects a mismatched %s before linking a checkout", async (_reason, userId, customer) => {
    mocks.constructEvent.mockReturnValue({
      id: "evt_mismatch",
      type: "checkout.session.completed",
      data: { object: { subscription: "sub_1", client_reference_id: userId, customer } },
    });
    mocks.retrieveSubscription.mockResolvedValue(
      makeSubscription({ metadata: { user_id: "user_1" } }),
    );
    const subs = query({ data: null, error: null });
    const tables = vi.fn((table: string) =>
      table === "subscriptions" ? subs : query({ error: null }),
    );
    mocks.createServiceClient.mockReturnValue({ from: tables });
    expect((await POST(request())).status).toBe(500);
    if (typeof customer === "string") expect(subs.eq).toHaveBeenCalledWith("user_id", userId);
    expect(subs.insert).not.toHaveBeenCalled();
    expect(subs.update).not.toHaveBeenCalled();
    expect(mocks.sendSubscriptionStartedEmail).not.toHaveBeenCalled();
  });

  it("rejects oversized webhook bodies even without Content-Length", async () => {
    const response = await POST(
      new Request("https://go-daily.app/api/stripe/webhook", {
        method: "POST",
        headers: { "stripe-signature": "sig" },
        body: "x".repeat(1_000_001),
      }),
    );

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: "payload_too_large" });
    expect(mocks.constructEvent).not.toHaveBeenCalled();
    expect(mocks.createServiceClient).not.toHaveBeenCalled();
  });

  it("rejects a first checkout when its customer already belongs to another account", async () => {
    mocks.constructEvent.mockReturnValue({
      id: "evt_shared_customer",
      type: "checkout.session.completed",
      data: { object: { subscription: "sub_2", client_reference_id: "user_2", customer: "cus_1" } },
    });
    mocks.retrieveSubscription.mockResolvedValue(
      makeSubscription({ id: "sub_2", metadata: { user_id: "user_2" } }),
    );
    const existing = {
      user_id: "user_1",
      stripe_customer_id: "cus_1",
      stripe_subscription_id: "sub_1",
    };
    const subs = query({ error: null });
    subs.eq = vi.fn((key: keyof typeof existing, value: string) => {
      subs.maybeSingle = vi.fn(async () => ({
        data: existing[key] === value ? existing : null,
        error: null,
      }));
      return subs;
    });
    mocks.createServiceClient.mockReturnValue({
      from: (table: string) => (table === "subscriptions" ? subs : query({ error: null })),
    });
    expect((await POST(request())).status).toBe(500);
    expect(subs.eq).toHaveBeenCalledWith("stripe_customer_id", "cus_1");
    expect(subs.insert).not.toHaveBeenCalled();
    expect(subs.update).not.toHaveBeenCalled();
    expect(mocks.sendSubscriptionStartedEmail).not.toHaveBeenCalled();
  });

  it("skips already processed duplicate events before running subscription work", async () => {
    mocks.constructEvent.mockReturnValue({
      id: "evt_done",
      type: "checkout.session.completed",
      data: { object: { subscription: "sub_1", client_reference_id: "user_1" } },
    });

    const admin = {
      from: vi
        .fn()
        .mockReturnValueOnce(query({ error: { code: "23505", message: "duplicate" } }))
        .mockReturnValueOnce(
          query({
            data: { processed_at: "2026-04-23T00:00:00.000Z", processing_started_at: null },
            error: null,
          }),
        ),
    };
    mocks.createServiceClient.mockReturnValue(admin);

    const response = await POST(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, duplicate: true });
    expect(mocks.retrieveSubscription).not.toHaveBeenCalled();
  });

  it("uses checkout session client_reference_id as the user fallback", async () => {
    mocks.constructEvent.mockReturnValue({
      id: "evt_checkout",
      type: "checkout.session.completed",
      data: { object: { subscription: "sub_1", client_reference_id: "user_1" } },
    });
    mocks.retrieveSubscription.mockResolvedValue(makeSubscription());

    const subscriptionQ = query({ error: null });
    const profileQ = query({
      data: { locale: "zh", email_opt_out: false, email_unsubscribe_token: "tok_started" },
      error: null,
    });
    const admin = {
      auth: {
        admin: {
          getUserById: vi.fn().mockResolvedValue({
            data: { user: { email: "user@example.com" } },
            error: null,
          }),
        },
      },
      from: vi
        .fn()
        .mockReturnValueOnce(query({ error: null })) // stripe_events insert claim
        .mockReturnValueOnce(subscriptionQ) // subscriptions select existing
        .mockReturnValueOnce(subscriptionQ) // customer must be unlinked on first insert
        .mockReturnValueOnce(subscriptionQ) // subscriptions write
        .mockReturnValueOnce(query({ error: null })) // stripe_events mark processed
        .mockReturnValueOnce(profileQ), // profiles email state
    };
    mocks.createServiceClient.mockReturnValue(admin);

    const response = await POST(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(subscriptionQ.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: "user_1",
        stripe_customer_id: "cus_1",
        stripe_subscription_id: "sub_1",
        plan: "pro_monthly",
        status: "active",
      }),
    );
    expect(admin.auth.admin.getUserById).toHaveBeenCalledWith("user_1");
    expect(mocks.sendSubscriptionStartedEmail).toHaveBeenCalledWith({
      to: "user@example.com",
      locale: "zh",
      trialing: false,
      unsubscribeToken: "tok_started",
    });
  });

  it("marks subscription events processed when the linked user has already been deleted", async () => {
    const canceled = makeSubscription({
      metadata: { user_id: "deleted-user" },
      status: "canceled",
    });
    mocks.constructEvent.mockReturnValue({
      id: "evt_deleted_user",
      type: "customer.subscription.deleted",
      data: { object: canceled },
    });
    mocks.retrieveSubscription.mockResolvedValue(canceled);

    const existingSelectQ = query({ data: null, error: null });
    const writeQ = query({ data: null, error: null });
    writeQ.insert = vi.fn(() =>
      Promise.resolve({ error: { code: "23503", message: "foreign key violation" } }),
    );
    const markProcessedQ = query({ error: null });
    const admin = {
      from: vi
        .fn()
        .mockReturnValueOnce(query({ error: null })) // stripe_events insert claim
        .mockReturnValueOnce(existingSelectQ) // subscriptions select existing
        .mockReturnValueOnce(writeQ) // subscriptions write
        .mockReturnValueOnce(markProcessedQ), // stripe_events mark processed
    };
    mocks.createServiceClient.mockReturnValue(admin);

    const response = await POST(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(writeQ.insert).toHaveBeenCalled();
    expect(markProcessedQ.update).toHaveBeenCalledWith(
      expect.objectContaining({
        processed_at: expect.any(String),
        processing_started_at: null,
        last_error: null,
      }),
    );
  });

  it("ignores stale cancellation events from an older subscription when a newer Pro subscription exists", async () => {
    const oldSubscription = makeSubscription({
      id: "sub_old",
      metadata: { user_id: "user_1" },
      status: "canceled",
    });
    mocks.constructEvent.mockReturnValue({
      id: "evt_stale_cancel",
      type: "customer.subscription.deleted",
      data: { object: oldSubscription },
    });
    mocks.retrieveSubscription.mockResolvedValue(oldSubscription);

    const existingSelectQ = query({
      data: {
        user_id: "user_1",
        stripe_subscription_id: "sub_current",
        status: "active",
        first_paid_at: null,
        coach_anchor_day: null,
      },
      error: null,
    });
    const markProcessedQ = query({ error: null });
    const admin = {
      from: vi
        .fn()
        .mockReturnValueOnce(query({ error: null })) // stripe_events insert claim
        .mockReturnValueOnce(existingSelectQ) // subscriptions select existing
        .mockReturnValueOnce(markProcessedQ), // stripe_events mark processed
    };
    mocks.createServiceClient.mockReturnValue(admin);

    const response = await POST(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(existingSelectQ.update).not.toHaveBeenCalled();
    expect(markProcessedQ.update).toHaveBeenCalled();
  });

  it("captures trial_started for Checkout sessions that create a trial subscription", async () => {
    const trialEnd = Math.floor(new Date("2026-05-01T00:00:00.000Z").getTime() / 1000);
    mocks.constructEvent.mockReturnValue({
      id: "evt_checkout_trial",
      type: "checkout.session.completed",
      data: { object: { subscription: "sub_1", client_reference_id: "user_1" } },
    });
    mocks.retrieveSubscription.mockResolvedValue(
      makeSubscription({ status: "trialing", trial_end: trialEnd }),
    );

    const admin = {
      auth: {
        admin: {
          getUserById: vi.fn().mockResolvedValue({
            data: { user: { email: "trial@example.com" } },
            error: null,
          }),
        },
      },
      from: vi
        .fn()
        .mockReturnValueOnce(query({ error: null }))
        .mockReturnValueOnce(query({ data: null, error: null }))
        .mockReturnValueOnce(query({ data: null, error: null })) // customer lookup
        .mockReturnValueOnce(query({ error: null }))
        .mockReturnValueOnce(query({ error: null }))
        .mockReturnValueOnce(
          query({
            data: { locale: "en", email_opt_out: false, email_unsubscribe_token: null },
            error: null,
          }),
        ),
    };
    mocks.createServiceClient.mockReturnValue(admin);

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.captureServerEvent).toHaveBeenCalledWith({
      distinctId: "user_1",
      event: "trial_started",
      properties: expect.objectContaining({
        plan: "pro_monthly",
        interval: "monthly",
        trialEnd: "2026-05-01T00:00:00.000Z",
      }),
    });
    expect(mocks.sendSubscriptionStartedEmail).toHaveBeenCalledWith({
      to: "trial@example.com",
      locale: "en",
      trialing: true,
      unsubscribeToken: null,
    });
  });

  it("does not send subscription-started email when the profile is opted out", async () => {
    mocks.constructEvent.mockReturnValue({
      id: "evt_checkout_optout",
      type: "checkout.session.completed",
      data: { object: { subscription: "sub_1", client_reference_id: "user_1" } },
    });
    mocks.retrieveSubscription.mockResolvedValue(makeSubscription());

    const admin = {
      auth: { admin: { getUserById: vi.fn() } },
      from: vi
        .fn()
        .mockReturnValueOnce(query({ error: null }))
        .mockReturnValueOnce(query({ data: null, error: null }))
        .mockReturnValueOnce(query({ data: null, error: null })) // customer lookup
        .mockReturnValueOnce(query({ error: null }))
        .mockReturnValueOnce(query({ error: null }))
        .mockReturnValueOnce(
          query({
            data: { locale: "en", email_opt_out: true, email_unsubscribe_token: "tok_started" },
            error: null,
          }),
        ),
    };
    mocks.createServiceClient.mockReturnValue(admin);

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.sendSubscriptionStartedEmail).not.toHaveBeenCalled();
    expect(admin.auth.admin.getUserById).not.toHaveBeenCalled();
  });

  // Stripe does not deliver events in order and retries a failed one for days.
  describe("subscription events out of order", () => {
    it("releases the claim when a newer write lands while Stripe is responding", async () => {
      mocks.constructEvent.mockReturnValue({
        id: "evt_race",
        type: "invoice.payment_failed",
        data: { object: makeInvoice() },
      });
      const initial = "2026-04-01T00:00:00.000Z";
      let version = initial;
      let expectedVersion: string | undefined;
      const subscriptions = query({ error: null });
      subscriptions.maybeSingle = vi.fn(async () => ({
        data: { user_id: "user_1", stripe_subscription_id: "sub_1", updated_at: version },
        error: null,
      }));
      subscriptions.eq = vi.fn((key: string, value: string) => {
        if (key === "updated_at") expectedVersion = value;
        return subscriptions;
      });
      subscriptions.single = vi.fn(async () => ({
        error: expectedVersion === version ? null : { code: "PGRST116", message: "no rows" },
      }));
      mocks.retrieveSubscription.mockImplementation(async () => {
        version = "2026-04-02T00:00:00.000Z";
        return makeSubscription({ metadata: { user_id: "user_1" }, status: "past_due" });
      });
      const events = query({ error: null });
      mocks.createServiceClient.mockReturnValue({
        from: (table: string) => (table === "subscriptions" ? subscriptions : events),
      });
      expect((await POST(request())).status).toBe(500);
      expect(subscriptions.eq).toHaveBeenCalledWith("stripe_customer_id", "cus_1");
      expect(expectedVersion).toBe(initial);
      expect(mocks.retrieveSubscription).toHaveBeenCalledOnce();
      expect(events.update).toHaveBeenCalledWith(
        expect.objectContaining({ processing_started_at: null, last_error: expect.any(String) }),
      );
      expect(mocks.sendPaymentFailedEmail).not.toHaveBeenCalled();
      expect(mocks.captureServerEvent).not.toHaveBeenCalled();
    });

    it.each(["customer.subscription.created", "customer.subscription.updated"])(
      "writes what Stripe says now when a late %s event still says active",
      async (type) => {
        mocks.constructEvent.mockReturnValue({
          id: "evt_late",
          type,
          data: {
            object: makeSubscription({ metadata: { user_id: "user_1" }, status: "active" }),
          },
        });
        // The subscription has been cancelled since the event was generated.
        mocks.retrieveSubscription.mockResolvedValue(
          makeSubscription({ metadata: { user_id: "user_1" }, status: "canceled" }),
        );

        const write = query({ error: null });
        const admin = {
          from: vi
            .fn()
            .mockReturnValueOnce(query({ error: null })) // stripe_events insert claim
            .mockReturnValueOnce(
              query({
                data: {
                  user_id: "user_1",
                  stripe_subscription_id: "sub_1",
                  status: "canceled",
                  updated_at: "2026-01-01",
                },
                error: null,
              }),
            ) // subscriptions select existing
            .mockReturnValueOnce(write) // subscriptions write
            .mockReturnValueOnce(query({ error: null })), // stripe_events mark processed
        };
        mocks.createServiceClient.mockReturnValue(admin);

        const response = await POST(request());

        expect(response.status).toBe(200);
        expect(mocks.retrieveSubscription).toHaveBeenCalledWith("sub_1");
        expect(write.update).toHaveBeenCalledWith(
          expect.objectContaining({ user_id: "user_1", status: "canceled" }),
        );
      },
    );

    it("answers 500 so Stripe retries when the subscription cannot be fetched", async () => {
      mocks.constructEvent.mockReturnValue({
        id: "evt_fetch_failed",
        type: "customer.subscription.updated",
        data: { object: makeSubscription({ metadata: { user_id: "user_1" } }) },
      });
      mocks.retrieveSubscription.mockRejectedValue(new Error("stripe unavailable"));

      const released = query({ error: null });
      const admin = {
        from: vi
          .fn()
          .mockReturnValueOnce(query({ error: null })) // stripe_events insert claim
          .mockReturnValueOnce(query({ data: null, error: null })) // subscriptions read before Stripe
          .mockReturnValueOnce(released), // stripe_events release failed claim
      };
      mocks.createServiceClient.mockReturnValue(admin);

      const response = await POST(request());

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toEqual({ error: "handler_failed" });
      expect(released.update).toHaveBeenCalledWith(
        expect.objectContaining({ processing_started_at: null, last_error: "stripe unavailable" }),
      );
    });
  });

  describe("invoice.paid", () => {
    const firstPaidIso = "2026-05-12T00:00:00.000Z";
    const firstPaidEpochSeconds = Math.floor(new Date(firstPaidIso).getTime() / 1000);

    it.each([
      { first_paid_at: null, coach_anchor_day: null },
      { first_paid_at: "2026-04-09T00:00:00.000Z", coach_anchor_day: 9 },
    ])("preserves payment history for an unknown price ($first_paid_at)", async (history) => {
      mocks.constructEvent.mockReturnValue({
        id: "evt_unknown_price_paid",
        type: "invoice.paid",
        data: { object: makeInvoice({ status_transitions: { paid_at: firstPaidEpochSeconds } }) },
      });
      mocks.retrieveSubscription.mockResolvedValue(
        makeSubscription({
          metadata: { user_id: "user_1" },
          items: { data: [{ price: { id: "other" } }] },
        }),
      );
      const subs = query({
        data: {
          user_id: "user_1",
          stripe_customer_id: "cus_1",
          stripe_subscription_id: "sub_1",
          updated_at: "2026-05-01",
          ...history,
        },
        error: null,
      });
      mocks.createServiceClient.mockReturnValue({
        from: (table: string) => (table === "subscriptions" ? subs : query({ error: null })),
      });
      expect((await POST(request())).status).toBe(200);
      expect(subs.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: "unrecognized_price", ...history }),
      );
      expect(mocks.captureServerEvent).not.toHaveBeenCalled();
    });

    it("uses a fresh Stripe read after discovering a missing customer ID", async () => {
      mocks.constructEvent.mockReturnValue({
        id: "evt_legacy",
        type: "invoice.paid",
        data: { object: makeInvoice({ customer: null }) },
      });
      mocks.retrieveSubscription
        .mockResolvedValueOnce(makeSubscription({ metadata: { user_id: "user_1" } }))
        .mockResolvedValueOnce(
          makeSubscription({ metadata: { user_id: "user_1" }, status: "canceled" }),
        );
      const subs = query({ data: null, error: null });
      mocks.createServiceClient.mockReturnValue({
        from: (table: string) => (table === "subscriptions" ? subs : query({ error: null })),
      });
      expect((await POST(request())).status).toBe(200);
      expect(mocks.retrieveSubscription).toHaveBeenCalledTimes(2);
      expect(subs.insert).toHaveBeenCalledWith(expect.objectContaining({ status: "canceled" }));
    });

    it.each(["", "other_user"])(
      "does not use an invoice or its customer as authority for owner '%s'",
      async (user_id) => {
        mocks.constructEvent.mockReturnValue({
          id: "evt_untrusted_owner",
          type: "invoice.paid",
          data: {
            object: makeInvoice({
              parent: {
                subscription_details: { subscription: "sub_1", metadata: { user_id: "user_1" } },
              },
            }),
          },
        });
        mocks.retrieveSubscription.mockResolvedValue(makeSubscription({ metadata: { user_id } }));
        const subs = query({
          data: { user_id: "user_1", stripe_customer_id: "cus_1" },
          error: null,
        });
        mocks.createServiceClient.mockReturnValue({
          from: (table: string) => (table === "subscriptions" ? subs : query({ error: null })),
        });
        expect((await POST(request())).status).toBe(user_id ? 500 : 200);
        expect(subs.update).not.toHaveBeenCalled();
        expect(subs.insert).not.toHaveBeenCalled();
        expect(mocks.captureServerEvent).not.toHaveBeenCalled();
      },
    );

    it("writes first_paid_at and coach_anchor_day on first real charge", async () => {
      mocks.constructEvent.mockReturnValue({
        id: "evt_invoice_first",
        type: "invoice.paid",
        data: {
          object: makeInvoice({
            status_transitions: { paid_at: firstPaidEpochSeconds },
          }),
        },
      });
      mocks.retrieveSubscription.mockResolvedValue(
        makeSubscription({ metadata: { user_id: "user_1" }, trial_end: firstPaidEpochSeconds }),
      );

      const existingSelect = query({ data: null, error: null });
      const write = query({ error: null });
      const admin = {
        from: vi
          .fn()
          .mockReturnValueOnce(query({ error: null })) // stripe_events insert claim
          .mockReturnValueOnce(existingSelect) // subscriptions select existing
          .mockReturnValueOnce(write) // subscriptions write
          .mockReturnValueOnce(query({ error: null })), // stripe_events mark processed
      };
      mocks.createServiceClient.mockReturnValue(admin);

      const response = await POST(request());

      expect(response.status).toBe(200);
      expect(mocks.retrieveSubscription).toHaveBeenCalledWith("sub_1");
      expect(write.insert).toHaveBeenCalledTimes(1);
      expect(write.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: "user_1",
          first_paid_at: firstPaidIso,
          coach_anchor_day: 12,
        }),
      );
      expect(mocks.captureServerEvent).toHaveBeenCalledWith({
        distinctId: "user_1",
        event: "subscription_activated",
        properties: expect.objectContaining({
          plan: "pro_monthly",
          interval: "monthly",
          revenueUsd: 9.99,
          currency: "usd",
        }),
      });
      expect(mocks.captureServerEvent).toHaveBeenCalledWith(
        expect.objectContaining({ event: "trial_converted" }),
      );
    });

    it("does not overwrite first_paid_at on subsequent invoice.paid events", async () => {
      const originalFirstPaidIso = "2026-05-12T00:00:00.000Z";
      const laterPaidEpochSeconds = Math.floor(
        new Date("2026-06-12T00:00:00.000Z").getTime() / 1000,
      );

      mocks.constructEvent.mockReturnValue({
        id: "evt_invoice_second",
        type: "invoice.paid",
        data: {
          object: makeInvoice({
            status_transitions: { paid_at: laterPaidEpochSeconds },
          }),
        },
      });
      mocks.retrieveSubscription.mockResolvedValue(
        makeSubscription({ metadata: { user_id: "user_1" }, trial_end: firstPaidEpochSeconds }),
      );

      const existingSelect = query({
        data: {
          user_id: "user_1",
          updated_at: "2026-01-01",
          first_paid_at: originalFirstPaidIso,
          coach_anchor_day: 12,
        },
        error: null,
      });
      const write = query({ error: null });
      const admin = {
        from: vi
          .fn()
          .mockReturnValueOnce(query({ error: null }))
          .mockReturnValueOnce(existingSelect)
          .mockReturnValueOnce(write)
          .mockReturnValueOnce(query({ error: null })),
      };
      mocks.createServiceClient.mockReturnValue(admin);

      const response = await POST(request());

      expect(response.status).toBe(200);
      expect(write.update).toHaveBeenCalledWith(
        expect.objectContaining({
          first_paid_at: originalFirstPaidIso,
          coach_anchor_day: 12,
        }),
      );
      expect(mocks.captureServerEvent).toHaveBeenCalledWith(
        expect.objectContaining({ event: "subscription_activated" }),
      );
      expect(mocks.captureServerEvent).not.toHaveBeenCalledWith(
        expect.objectContaining({ event: "trial_converted" }),
      );
    });

    it("ignores trial invoice (amount_paid = 0) without touching subscriptions", async () => {
      mocks.constructEvent.mockReturnValue({
        id: "evt_invoice_trial",
        type: "invoice.paid",
        data: {
          object: makeInvoice({
            amount_paid: 0,
            status_transitions: { paid_at: firstPaidEpochSeconds },
          }),
        },
      });

      const admin = {
        from: vi
          .fn()
          .mockReturnValueOnce(query({ error: null })) // stripe_events insert claim
          .mockReturnValueOnce(query({ error: null })), // stripe_events mark processed
      };
      mocks.createServiceClient.mockReturnValue(admin);

      const response = await POST(request());

      expect(response.status).toBe(200);
      expect(mocks.retrieveSubscription).not.toHaveBeenCalled();
      expect(admin.from).toHaveBeenCalledTimes(2);
      // Only stripe_events table is touched, never subscriptions.
      const tablesTouched = admin.from.mock.calls.map((call) => call[0]);
      expect(tablesTouched).toEqual(["stripe_events", "stripe_events"]);
    });

    it("skips when invoice has no subscription id", async () => {
      mocks.constructEvent.mockReturnValue({
        id: "evt_invoice_orphan",
        type: "invoice.paid",
        data: {
          object: makeInvoice({
            parent: null,
            amount_paid: 999,
            status_transitions: { paid_at: firstPaidEpochSeconds },
          }),
        },
      });

      const admin = {
        from: vi
          .fn()
          .mockReturnValueOnce(query({ error: null }))
          .mockReturnValueOnce(query({ error: null })),
      };
      mocks.createServiceClient.mockReturnValue(admin);

      const response = await POST(request());

      expect(response.status).toBe(200);
      expect(mocks.retrieveSubscription).not.toHaveBeenCalled();
    });
  });

  describe("invoice.payment_failed", () => {
    it("still captures trial abandonment before the first paid invoice", async () => {
      mocks.constructEvent.mockReturnValue({
        id: "evt_first_charge_failed",
        type: "invoice.payment_failed",
        data: { object: makeInvoice({ amount_paid: 0 }) },
      });
      mocks.retrieveSubscription.mockResolvedValue(
        makeSubscription({
          metadata: { user_id: "user_1" },
          status: "past_due",
          trial_end: RENEWAL_FAILED_AT,
        }),
      );
      mocks.createServiceClient.mockReturnValue({
        from: (table: string) =>
          query({ data: table === "profiles" ? { email_opt_out: true } : null, error: null }),
      });
      expect((await POST(request())).status).toBe(200);
      expect(mocks.captureServerEvent).toHaveBeenCalledWith(
        expect.objectContaining({ event: "trial_abandoned" }),
      );
    });

    it("stores the past_due subscription as paid through the failed renewal and sends an account reminder after processing", async () => {
      mocks.constructEvent.mockReturnValue({
        id: "evt_invoice_failed",
        type: "invoice.payment_failed",
        data: { object: makeInvoice() },
      });
      // Stripe opened the next period when it created the renewal invoice, so
      // the period end is a month away although nothing was collected.
      mocks.retrieveSubscription.mockResolvedValue(
        makeSubscription({
          metadata: { user_id: "user_1" },
          status: "past_due",
          trial_end: RENEWAL_FAILED_AT - 30 * 86_400,
          items: {
            data: [
              {
                price: { id: "price_monthly", recurring: { interval: "month" } },
                current_period_start: RENEWAL_FAILED_AT,
                current_period_end: RENEWAL_FAILED_AT + 30 * 86_400,
              },
            ],
          },
        }),
      );

      const existingSelect = query({
        data: {
          user_id: "user_1",
          updated_at: "2026-01-01",
          first_paid_at: "2026-05-12T00:00:00.000Z",
          coach_anchor_day: 12,
        },
        error: null,
      });
      const write = query({ error: null });
      const profileSelect = query({
        data: {
          locale: "zh",
          email_opt_out: false,
          email_unsubscribe_token: "tok_1",
        },
        error: null,
      });
      const admin = {
        auth: {
          admin: {
            getUserById: vi.fn().mockResolvedValue({
              data: { user: { email: "user@example.com" } },
              error: null,
            }),
          },
        },
        from: vi
          .fn()
          .mockReturnValueOnce(query({ error: null })) // stripe_events insert claim
          .mockReturnValueOnce(existingSelect) // subscriptions select existing
          .mockReturnValueOnce(write) // subscriptions write
          .mockReturnValueOnce(query({ error: null })) // stripe_events mark processed
          .mockReturnValueOnce(profileSelect), // profiles email state
      };
      mocks.createServiceClient.mockReturnValue(admin);

      const response = await POST(request());

      expect(response.status).toBe(200);
      expect(mocks.retrieveSubscription).toHaveBeenCalledWith("sub_1");
      expect(write.update).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: "user_1",
          status: "past_due",
          current_period_end: new Date(RENEWAL_FAILED_AT * 1000).toISOString(),
          first_paid_at: "2026-05-12T00:00:00.000Z",
          coach_anchor_day: 12,
        }),
      );
      expect(mocks.createPortalSession).not.toHaveBeenCalled();
      expect(mocks.sendPaymentFailedEmail).toHaveBeenCalledWith({
        to: "user@example.com",
        locale: "zh",
        unsubscribeToken: "tok_1",
      });
      expect(mocks.captureServerEvent).toHaveBeenCalledWith({
        distinctId: "user_1",
        event: "subscription_past_due",
        properties: expect.objectContaining({
          plan: "pro_monthly",
          interval: "monthly",
        }),
      });
      expect(mocks.captureServerEvent).not.toHaveBeenCalledWith(
        expect.objectContaining({ event: "trial_abandoned" }),
      );
    });

    // The handler used to write `past_due` whatever Stripe said.
    it.each([
      ["a first payment that failed, which was never paid for", "incomplete"],
      ["a subscription that recovered before this event was retried", "active"],
    ])("keeps Stripe's status for %s", async (_label, status) => {
      mocks.constructEvent.mockReturnValue({
        id: "evt_invoice_failed_status",
        type: "invoice.payment_failed",
        data: { object: makeInvoice() },
      });
      mocks.retrieveSubscription.mockResolvedValue(
        makeSubscription({ metadata: { user_id: "user_1" }, status }),
      );

      const write = query({ error: null });
      const admin = {
        auth: {
          admin: {
            getUserById: vi.fn().mockResolvedValue({
              data: { user: { email: "user@example.com" } },
              error: null,
            }),
          },
        },
        from: vi
          .fn()
          .mockReturnValueOnce(query({ error: null })) // stripe_events insert claim
          .mockReturnValueOnce(query({ data: null, error: null })) // subscriptions select existing
          .mockReturnValueOnce(write) // subscriptions write
          .mockReturnValueOnce(query({ data: { email_opt_out: true }, error: null })) // profiles
          .mockReturnValueOnce(query({ error: null })), // stripe_events mark processed
      };
      mocks.createServiceClient.mockReturnValue(admin);

      const response = await POST(request());

      expect(response.status).toBe(200);
      expect(write.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          status,
          current_period_end: new Date(1_777_000_000 * 1000).toISOString(),
        }),
      );
    });

    it("does not send billing email when the profile is opted out", async () => {
      mocks.constructEvent.mockReturnValue({
        id: "evt_invoice_failed_optout",
        type: "invoice.payment_failed",
        data: { object: makeInvoice() },
      });
      mocks.retrieveSubscription.mockResolvedValue(
        makeSubscription({ metadata: { user_id: "user_1" }, status: "active" }),
      );

      const write = query({ error: null });
      const admin = {
        auth: { admin: { getUserById: vi.fn() } },
        from: vi
          .fn()
          .mockReturnValueOnce(query({ error: null }))
          .mockReturnValueOnce(query({ data: null, error: null }))
          .mockReturnValueOnce(write)
          .mockReturnValueOnce(
            query({
              data: { locale: "en", email_opt_out: true, email_unsubscribe_token: "tok_1" },
              error: null,
            }),
          )
          .mockReturnValueOnce(query({ error: null })),
      };
      mocks.createServiceClient.mockReturnValue(admin);

      const response = await POST(request());

      expect(response.status).toBe(200);
      expect(mocks.sendPaymentFailedEmail).not.toHaveBeenCalled();
      expect(mocks.createPortalSession).not.toHaveBeenCalled();
    });
  });
});
