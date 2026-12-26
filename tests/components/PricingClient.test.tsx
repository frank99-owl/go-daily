import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PricingClient } from "@/app/[locale]/pricing/PricingClient";
import { LocaleProvider } from "@/lib/i18n/i18n";

const trackMock = vi.hoisted(() => vi.fn());
const pushMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/posthog/events", () => ({
  track: trackMock,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), refresh: vi.fn() }),
}));

function renderPricing(viewerPlan: "guest" | "free" | "pro", hasBillingPortal = false) {
  return render(
    <LocaleProvider initialLocale="zh">
      <PricingClient
        viewerPlan={viewerPlan}
        locale="zh"
        hasBillingPortal={hasBillingPortal}
        trialDays={viewerPlan === "pro" ? 0 : 3}
      />
    </LocaleProvider>,
  );
}

/**
 * Returns a fetch mock that resolves with the given response after awaiting
 * the returned `resolve`. Lets tests assert on the in-flight UI without the
 * component navigating away via window.location.href.
 */
function deferredFetchMock() {
  let resolveFn: ((value: unknown) => void) | undefined;
  const fetchFn = vi.fn(
    () =>
      new Promise((resolve) => {
        resolveFn = resolve;
      }),
  );
  return {
    fetchFn,
    resolve: (body: object, status = 200) =>
      resolveFn?.({ ok: status < 400, status, json: () => Promise.resolve(body) }),
  };
}

describe("PricingClient", () => {
  beforeEach(() => {
    trackMock.mockReset();
    pushMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("fires pricing_viewed on mount with the viewer plan", () => {
    renderPricing("free");
    expect(trackMock).toHaveBeenCalledWith("pricing_viewed", {
      locale: "zh",
      plan: "free",
      source: "pricing",
    });
  });

  // Checkout grants the trial once per account, so the page must not promise
  // it to someone who will be charged at once.
  describe("trial line", () => {
    it("withholds checkout and trial copy when the plan could not be confirmed", () => {
      render(
        <LocaleProvider initialLocale="en">
          <PricingClient viewerPlan="free" locale="en" trialDays={3} billingUnavailable />
        </LocaleProvider>,
      );
      expect(screen.getByRole("alert")).toHaveTextContent(/verify your plan/);
      expect(screen.queryByText(/trial with a payment card/)).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /Start (monthly|yearly) plan/i }),
      ).not.toBeInTheDocument();
    });

    it("shows the trial to an account that has never subscribed", () => {
      renderPricing("free");
      expect(screen.getByText("包含 3 天银行卡试用期。")).toBeTruthy();
    });

    it.each([
      ["zh", "包含 14 天银行卡试用期。"],
      ["en", "14-day trial with a payment card."],
      ["ja", "14 日間のカード試用付き。"],
      ["ko", "14일 카드 체험 포함."],
    ] as const)("shows the configured duration in %s", (locale, trial) => {
      render(
        <LocaleProvider initialLocale={locale}>
          <PricingClient viewerPlan="free" locale={locale} trialDays={14} />
        </LocaleProvider>,
      );
      expect(screen.getByText(trial)).toBeInTheDocument();
    });

    it.each([false, true])("hides a zero-day trial with billing history %s", (hasBillingPortal) => {
      render(
        <LocaleProvider initialLocale="zh">
          <PricingClient
            viewerPlan="free"
            locale="zh"
            hasBillingPortal={hasBillingPortal}
            trialDays={0}
          />
        </LocaleProvider>,
      );
      expect(screen.queryByText(/银行卡试用期/)).toBeNull();
      // The plan is still on offer, only without the trial.
      expect(screen.getByRole("button", { name: /开始月付计划/ })).toBeTruthy();
    });
  });

  it("offers the account page instead of another checkout during collection", () => {
    render(
      <LocaleProvider initialLocale="zh">
        <PricingClient
          viewerPlan="free"
          locale="zh"
          hasBillingPortal
          billingPending
          trialDays={3}
        />
      </LocaleProvider>,
    );
    expect(screen.getByRole("link").getAttribute("href")).toBe("/zh/account");
    expect(screen.queryByRole("button", { name: /开始月付计划/ })).toBeNull();
    expect(screen.queryByText("包含 3 天银行卡试用期。")).toBeNull();
  });

  describe("guest", () => {
    it("renders the sign-in CTA pointing back to the localized pricing page", () => {
      renderPricing("guest");
      const link = screen.getByRole("link", { name: "登录后继续" });
      expect(link.getAttribute("href")).toBe("/zh/login?next=%2Fzh%2Fpricing");
      // Sanity: the checkout CTA is not rendered for guests.
      expect(screen.queryByRole("button", { name: /开始月付计划/ })).toBeNull();
    });
  });

  describe("free", () => {
    it("fires checkout_click(monthly) and POSTs to /api/stripe/checkout when the monthly CTA is clicked", async () => {
      const { fetchFn } = deferredFetchMock();
      vi.stubGlobal("fetch", fetchFn);

      renderPricing("free");
      fireEvent.click(screen.getByRole("button", { name: "开始月付计划" }));

      await waitFor(() =>
        expect(trackMock).toHaveBeenCalledWith("checkout_click", {
          locale: "zh",
          interval: "monthly",
          plan: "free",
          source: "pricing",
        }),
      );
      expect(fetchFn).toHaveBeenCalledWith(
        "/api/stripe/checkout",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ interval: "monthly" }),
        }),
      );
    });

    it("switches to yearly pricing when the yearly tab is clicked and fires checkout_click(yearly)", async () => {
      const { fetchFn } = deferredFetchMock();
      vi.stubGlobal("fetch", fetchFn);

      renderPricing("free");
      fireEvent.click(screen.getByRole("tab", { name: "年付" }));
      expect(screen.getByText(/\$29\.90/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "开始年付计划" }));

      await waitFor(() =>
        expect(trackMock).toHaveBeenCalledWith("checkout_click", {
          locale: "zh",
          interval: "yearly",
          plan: "free",
          source: "pricing",
        }),
      );
      expect(fetchFn).toHaveBeenCalledWith(
        "/api/stripe/checkout",
        expect.objectContaining({
          body: JSON.stringify({ interval: "yearly" }),
        }),
      );
    });

    it("surfaces the localized error when the checkout API fails", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ error: "not_configured" }),
        } as Response),
      );

      renderPricing("free");
      fireEvent.click(screen.getByRole("button", { name: "开始月付计划" }));

      await waitFor(() => {
        expect(screen.getByRole("alert")).toHaveTextContent("无法启动结账流程");
      });
    });
  });

  describe("pro", () => {
    it("fires portal_click and POSTs to /api/stripe/portal when the manage button is clicked", async () => {
      const { fetchFn } = deferredFetchMock();
      vi.stubGlobal("fetch", fetchFn);

      renderPricing("pro", true);
      expect(screen.getByText("你已经是 Pro 用户啦")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "管理订阅" }));

      await waitFor(() =>
        expect(trackMock).toHaveBeenCalledWith("portal_click", {
          locale: "zh",
          source: "pricing",
          plan: "pro",
        }),
      );
      expect(fetchFn).toHaveBeenCalledWith(
        "/api/stripe/portal",
        expect.objectContaining({ method: "POST" }),
      );
      // Checkout CTAs should not exist for pro users.
      expect(screen.queryByRole("button", { name: /开始月付计划/ })).toBeNull();
    });

    it("does not show Stripe portal controls for manually granted Pro", () => {
      renderPricing("pro");

      expect(screen.getByText("你已经是 Pro 用户啦")).toBeInTheDocument();
      expect(screen.getByText(/这个账号是手动授予的 Pro/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "管理订阅" })).toBeNull();
      expect(screen.queryByRole("button", { name: /开始月付计划/ })).toBeNull();
    });
  });
});
