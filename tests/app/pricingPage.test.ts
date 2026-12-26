// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PricingPage from "@/app/[locale]/pricing/page";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  readSubscription: vi.fn(),
  trialDays: vi.fn(),
  grant: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: () => ({
    auth: { getUser: mocks.getUser },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: mocks.readSubscription }) }),
    }),
  }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.grant }) }) }),
  }),
}));
vi.mock("@/lib/stripe/server", () => ({ getStripeTrialDays: mocks.trialDays }));
vi.mock("@/app/[locale]/pricing/PricingClient", () => ({ PricingClient: () => null }));

async function pricingProps() {
  const page = await PricingPage({ params: Promise.resolve({ locale: "en" }) });
  return page.props.children.props;
}

describe("PricingPage trial eligibility", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({
      data: { user: { id: "fixture", email: "viewer@example.com" } },
      error: null,
    });
    mocks.readSubscription.mockResolvedValue({ data: null, error: null });
    mocks.trialDays.mockReturnValue(14);
    mocks.grant.mockResolvedValue({ data: null, error: null });
  });

  afterEach(() => vi.restoreAllMocks());

  it.each([0, 1, 14])(
    "passes Checkout's %i-day setting to first-time subscribers",
    async (days) => {
      mocks.trialDays.mockReturnValue(days);
      await expect(pricingProps()).resolves.toMatchObject({ trialDays: days });
    },
  );

  it("shows the configured trial for guests without querying subscriptions", async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: null },
      error: { name: "AuthSessionMissingError" },
    });
    await expect(pricingProps()).resolves.toMatchObject({ viewerPlan: "guest", trialDays: 14 });
    expect(mocks.readSubscription).not.toHaveBeenCalled();
  });

  it.each(["canceled", "incomplete_expired", "active", "past_due"])(
    "hides the trial after a %s subscription",
    async (status) => {
      mocks.readSubscription.mockResolvedValue({ data: { status }, error: null });
      await expect(pricingProps()).resolves.toMatchObject({ trialDays: 0 });
    },
  );

  it("does not offer a checkout trial to a manually granted Pro user", async () => {
    mocks.grant.mockResolvedValue({ data: { expires_at: "2099-01-01" }, error: null });
    await expect(pricingProps()).resolves.toMatchObject({ viewerPlan: "pro", trialDays: 0 });
  });

  it.each(["session", "subscription", "network", "grant query", "grant network"])(
    "does not offer a purchase on a %s error",
    async (kind) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const error = new Error("unavailable");
      if (kind === "session") mocks.getUser.mockResolvedValue({ data: { user: null }, error });
      if (kind === "subscription") mocks.readSubscription.mockResolvedValue({ data: null, error });
      if (kind === "network") mocks.readSubscription.mockRejectedValue(error);
      if (kind === "grant query") mocks.grant.mockResolvedValue({ data: null, error });
      if (kind === "grant network") mocks.grant.mockRejectedValue(error);
      await expect(pricingProps()).resolves.toMatchObject({
        trialDays: 0,
        billingUnavailable: true,
      });
    },
  );
});
