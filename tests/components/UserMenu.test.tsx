import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { UserMenu } from "@/components/UserMenu";
import { LocaleProvider } from "@/lib/i18n/i18n";

const mocks = vi.hoisted(() => ({ signOut: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, refresh: mocks.refresh }),
  usePathname: () => "/en/today",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { signOut: mocks.signOut } }),
}));
vi.mock("@/lib/auth/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/auth")>()),
  useCurrentUser: () => ({ user: { id: "user", email: "demo@example.com" }, loading: false }),
}));

describe("UserMenu", () => {
  it("keeps the menu open and offers another sign-out attempt after an SDK error", async () => {
    mocks.signOut
      .mockResolvedValueOnce({ error: new Error("offline") })
      .mockResolvedValueOnce({ error: null });
    render(
      <LocaleProvider initialLocale="en">
        <UserMenu />
      </LocaleProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "D" }));
    const button = screen.getByRole("menuitem", { name: "Sign out" });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't sign out. Please try again.",
    );
    expect(button).toBeEnabled();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();

    fireEvent.click(button);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/en"));
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
