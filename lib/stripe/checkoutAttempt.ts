import type Stripe from "stripe";

import type { createServiceClient } from "@/lib/supabase/service";

import { isTerminalSubscription } from "./billingStatus";
import { getStringId } from "./stripeWebhookHelpers";

type Admin = ReturnType<typeof createServiceClient>;
type Attempt = {
  attempt_id: string;
  price_id: string;
  session_id: string | null;
  created_at: string;
};
const table = "stripe_checkout_attempts";

async function readAttempt(admin: Admin, userId: string): Promise<Attempt | null> {
  const { data, error } = await admin
    .from(table)
    .select("attempt_id, price_id, session_id, created_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("checkout state unavailable");
  return data;
}

async function release(
  admin: Admin,
  userId: string,
  attempt: Pick<Attempt, "attempt_id" | "session_id">,
) {
  let deletion = admin
    .from(table)
    .delete()
    .eq("user_id", userId)
    .eq("attempt_id", attempt.attempt_id);
  // A slow create may have just committed a session. Never drop its reference.
  deletion = attempt.session_id
    ? deletion.eq("session_id", attempt.session_id)
    : deletion.is("session_id", null);
  const { data, error } = await deletion.select("attempt_id").maybeSingle();
  if (error) throw new Error("checkout state unavailable");
  return Boolean(data);
}

// An unpublished session cannot be used. A stale creator must still win the
// conditional update below before its URL can leave this server.
async function inspect(
  admin: Admin,
  userId: string,
  getStripe: () => Stripe,
  linkedId: string | null,
  priceId?: string,
) {
  const current = await readAttempt(admin, userId);
  if (!current) return "clear";
  if (!current.session_id) {
    if (Date.now() - Date.parse(current.created_at) < 120_000) return "busy";
  } else {
    const sessions = getStripe().checkout.sessions;
    const session = await sessions.retrieve(current.session_id);
    if (session.client_reference_id !== userId) throw new Error("checkout owner mismatch");
    if (session.status === "open") {
      if (current.price_id === priceId && session.url) return { url: session.url };
      // A switch or deletion must invalidate the old link first. If payment
      // wins this race, Stripe refuses expiration and we stop here.
      if ((await sessions.expire(session.id)).status !== "expired") return "busy";
    } else if (session.status === "complete") {
      if (!linkedId || getStringId(session.subscription) !== linkedId) return "busy";
    } else if (session.status !== "expired") return "busy";
  }
  return (await release(admin, userId, current)) ? "clear" : "busy";
}

export async function closeCheckoutForDeletion(
  admin: Admin,
  userId: string,
  getStripe: () => Stripe,
  linkedId: string | null,
) {
  return (await inspect(admin, userId, getStripe, linkedId)) === "clear";
}

export async function openCheckout({
  admin,
  userId,
  stripe,
  linkedId,
  priceId,
  create,
}: {
  admin: Admin;
  userId: string;
  stripe: Stripe;
  linkedId: string | null;
  priceId: string;
  create: (key: string) => Promise<Stripe.Checkout.Session>;
}): Promise<{ url: string } | null> {
  const state = await inspect(admin, userId, () => stripe, linkedId, priceId);
  if (state === "busy") return null;
  if (state !== "clear") return state;
  const { data, error } = await admin
    .from(table)
    .insert({ user_id: userId, price_id: priceId })
    .select("attempt_id")
    .single();
  if (error?.code === "23505") return null;
  if (error || !data) throw new Error("checkout reservation failed");
  // Recheck after winning the reservation. A previous attempt could have
  // completed and been released since this request first read the account.
  const { data: row, error: readError } = await admin
    .from("subscriptions")
    .select("stripe_subscription_id, status")
    .eq("user_id", userId)
    .maybeSingle();
  if (readError) throw new Error("subscription check failed");
  if (
    (row?.stripe_subscription_id ?? null) !== linkedId ||
    (row && !isTerminalSubscription(row.status))
  ) {
    await release(admin, userId, { ...data, session_id: null });
    return null;
  }
  const session = await create("checkout:" + data.attempt_id);
  if (!session.id || !session.url) throw new Error("checkout unavailable");
  const saved = await admin
    .from(table)
    .update({ session_id: session.id })
    .eq("user_id", userId)
    .eq("attempt_id", data.attempt_id)
    .is("session_id", null)
    .select("attempt_id")
    .maybeSingle();
  if (saved.error || !saved.data) throw new Error("checkout not confirmed");
  return { url: session.url };
}
