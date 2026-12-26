import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import AdminPage from "@/app/[locale]/admin/page";

vi.mock("@/lib/auth/useIsAdmin", () => ({
  useIsAdmin: () => ({ isAdmin: true, loading: false }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

it("distinguishes a failed list from an empty list and reports unconfirmed revocations", async () => {
  let reads = 0;
  vi.stubGlobal("confirm", () => true);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/admin/verify") return Response.json({ ok: true });
    if (url === "/api/admin/ops") return Response.json({}, { status: 503 });
    if (init?.method === "DELETE") return Response.json({}, { status: 500 });
    if (++reads === 1) return Response.json({}, { status: 503 });
    return Response.json({
      grants: [{ email: "learner@example.com", expires_at: "2030-01-01", granted_by: "admin" }],
    });
  });
  render(<AdminPage />);
  fireEvent.change(screen.getByPlaceholderText("Admin verification code"), {
    target: { value: "synthetic-input" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Enter" }));
  expect(await screen.findByText(/could not load grants/i)).toBeVisible();
  expect(screen.queryByText("No grants yet.")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Reload grants" }));
  fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
  expect(await screen.findByText(/could not confirm revocation/i)).toBeVisible();
  expect(screen.getByText("learner@example.com")).toBeVisible();
});
