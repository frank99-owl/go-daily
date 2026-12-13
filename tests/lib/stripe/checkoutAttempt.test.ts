// @vitest-environment node
import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

import { closeCheckoutForDeletion, openCheckout } from "@/lib/stripe/checkoutAttempt";

const pending = {
  attempt_id: "attempt",
  price_id: "monthly",
  session_id: "s1",
  created_at: new Date().toISOString(),
};
function fixture({
  attempt = pending,
  status = "open",
  owner = "user",
  conflict = false,
  lost = false,
  active = false,
}: {
  attempt?: typeof pending | null | (Omit<typeof pending, "session_id"> & { session_id: null });
  status?: string;
  owner?: string;
  conflict?: boolean;
  lost?: boolean;
  active?: boolean;
} = {}) {
  const expire = vi.fn(async () => ({ status: "expired" }));
  const retrieve = vi.fn(async () => ({
    id: "s1",
    url: "first",
    client_reference_id: owner,
    status,
    subscription: "sub1",
  }));
  const stripe = { checkout: { sessions: { retrieve, expire } } } as unknown as Stripe;
  const create = vi.fn(async () => ({ id: "s2", url: "next" }) as Stripe.Checkout.Session);
  const deletion = vi.fn();
  const insert = vi.fn();
  const update = vi.fn();
  const admin = {
    from: (table: string) => {
      let result: unknown =
        table === "subscriptions"
          ? active
            ? { status: "active", stripe_subscription_id: "sub1" }
            : null
          : attempt;
      const chain = {
        select: () => chain,
        eq: () => chain,
        is: () => chain,
        maybeSingle: async () => ({ data: result, error: null }),
        single: async () =>
          conflict ? { error: { code: "23505" } } : { data: { attempt_id: "next" } },
        delete: () => {
          deletion();
          return chain;
        },
        update: (data: unknown) => {
          update(data);
          result = lost ? null : { attempt_id: "next" };
          return chain;
        },
        insert: () => {
          insert();
          return chain;
        },
      };
      return chain;
    },
  } as unknown as Parameters<typeof openCheckout>[0]["admin"];
  const args = { admin, userId: "user", stripe, linkedId: null, priceId: "monthly", create };
  return { args, expire, create, deletion, insert, update, retrieve };
}

describe("checkout ownership and exclusivity", () => {
  it("returns the same open session on retries without creating another", async () => {
    const f = fixture();
    expect(await openCheckout(f.args)).toEqual({ url: "first" });
    expect(f.create).not.toHaveBeenCalled();
    expect(f.expire).not.toHaveBeenCalled();
  });
  it("expires a different price first and stores only the replacement session ID", async () => {
    const f = fixture();
    expect(await openCheckout({ ...f.args, priceId: "yearly" })).toEqual({ url: "next" });
    expect(f.expire).toHaveBeenCalledWith("s1");
    expect(f.expire).toHaveBeenCalledBefore(f.create);
    expect(f.create).toHaveBeenCalledWith("checkout:next");
    expect(f.update).toHaveBeenCalledWith({ session_id: "s2" });
  });
  it("stops a plan switch if Stripe cannot confirm expiration", async () => {
    const f = fixture();
    f.expire.mockRejectedValue(new Error("completed during switch"));
    await expect(openCheckout({ ...f.args, priceId: "yearly" })).rejects.toThrow();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.deletion).not.toHaveBeenCalled();
  });
  it("does not return a session belonging to another user", async () => {
    const f = fixture({ owner: "another" });
    await expect(openCheckout(f.args)).rejects.toThrow(/owner/);
    expect(f.create).not.toHaveBeenCalled();
  });
  it("holds completed checkouts until the webhook has linked them", async () => {
    const f = fixture({ status: "complete" });
    expect(await openCheckout(f.args)).toBeNull();
    expect(await closeCheckoutForDeletion(f.args.admin, "user", () => f.args.stripe, null)).toBe(
      false,
    );
    expect(f.deletion).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });
  it("closes outstanding links before allowing account deletion", async () => {
    const f = fixture();
    expect(await closeCheckoutForDeletion(f.args.admin, "user", () => f.args.stripe, null)).toBe(
      true,
    );
    expect(f.expire).toHaveBeenCalledBefore(f.deletion);
  });
  it("lets only the database reservation winner call Stripe", async () => {
    const f = fixture({ attempt: null, conflict: true });
    expect(await openCheckout(f.args)).toBeNull();
    expect(f.create).not.toHaveBeenCalled();
  });
  it("stops if another subscription appeared after the first account read", async () => {
    const f = fixture({ attempt: null, active: true });
    expect(await openCheckout(f.args)).toBeNull();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.deletion).toHaveBeenCalled();
  });
  it("never publishes a link without a recorded ID", async () => {
    const f = fixture({ attempt: null, lost: true });
    await expect(openCheckout(f.args)).rejects.toThrow(/not confirmed/);
  });
  it("waits for a fresh reservation but can recover from a stalled create", async () => {
    const a = { ...pending, session_id: null };
    expect(await openCheckout(fixture({ attempt: a }).args)).toBeNull();
    const f = fixture({ attempt: { ...a, created_at: new Date(0).toISOString() } });
    expect(await openCheckout(f.args)).toEqual({ url: "next" });
    expect(f.deletion).toHaveBeenCalled();
  });
});
