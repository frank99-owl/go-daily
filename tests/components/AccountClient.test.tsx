import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountClient } from "@/app/[locale]/account/AccountClient";
import { LocaleProvider } from "@/lib/i18n/i18n";

const trackMock = vi.hoisted(() => vi.fn());
const replaceMock = vi.hoisted(() => vi.fn());
const refreshMock = vi.hoisted(() => vi.fn());

const signOutMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { signOut: signOutMock } }),
}));

vi.mock("@/lib/posthog/events", () => ({
  track: trackMock,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock, refresh: refreshMock }),
}));

function renderAccount(hasBillingPortal = false) {
  return render(
    <LocaleProvider initialLocale="en">
      <AccountClient
        email="user@example.com"
        provider="google"
        hasBillingPortal={hasBillingPortal}
      />
    </LocaleProvider>,
  );
}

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

describe("AccountClient", () => {
  beforeEach(() => {
    signOutMock.mockReset().mockResolvedValue({ error: null });
    trackMock.mockReset();
    replaceMock.mockReset();
    refreshMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("does not show billing controls for users without a Stripe customer", () => {
    renderAccount(false);

    expect(screen.queryByRole("button", { name: "Manage subscription" })).toBeNull();
  });

  it("keeps the user on the account page after a sign-out error and allows retry", async () => {
    signOutMock.mockResolvedValueOnce({ error: new Error("offline") });
    renderAccount();
    const button = screen.getByRole("button", { name: "Sign out" });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't sign out. Please try again.",
    );
    expect(button).toBeEnabled();
    expect(replaceMock).not.toHaveBeenCalled();
    expect(refreshMock).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith("/en"));
    expect(refreshMock).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens the Stripe billing portal and tracks the account portal click", async () => {
    const { fetchFn } = deferredFetchMock();
    vi.stubGlobal("fetch", fetchFn);

    renderAccount(true);
    fireEvent.click(screen.getByRole("button", { name: "Manage subscription" }));

    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith("portal_click", {
        locale: "en",
        source: "account",
        plan: "pro",
      });
    });
    expect(fetchFn).toHaveBeenCalledWith(
      "/api/stripe/portal",
      expect.objectContaining({ method: "POST" }),
    );
    expect(screen.getByRole("button", { name: "Opening Stripe…" })).toBeDisabled();
  });

  it("shows a localized error when the portal API fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        json: () => Promise.resolve({ error: "no_subscription" }),
      } as Response),
    );

    renderAccount(true);
    fireEvent.click(screen.getByRole("button", { name: "Manage subscription" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Couldn't open subscription management. Please try again.",
      );
    });
  });
});
