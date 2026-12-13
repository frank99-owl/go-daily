import type Stripe from "stripe";

import type { createServiceClient } from "@/lib/supabase/service";

import { isTerminalSubscription } from "./billingStatus";
import { getProPriceId, inferPlanFromPriceId } from "./server";
import { getStringId, paidThrough, toIsoOrNull } from "./stripeWebhookHelpers";

const FOREIGN_KEY_VIOLATION = "23503";
function isForeignKeyViolation(error: { code?: string } | null | undefined): boolean {
  return error?.code === FOREIGN_KEY_VIOLATION;
}

/** True only when this subscription is recognized and its update was applied. */
export async function syncSubscription(
  admin: ReturnType<typeof createServiceClient>,
  sub: Stripe.Subscription,
  fallbackUserId?: string | null,
  extras?: {
    firstPaidAt?: string | null;
    coachAnchorDay?: number | null;
  },
) {
  const userId = sub.metadata?.user_id || fallbackUserId;
  if (!userId) {
    console.warn("[stripe/webhook] subscription missing metadata.user_id", {
      subscriptionId: sub.id,
    });
    return false;
  }

  if (fallbackUserId && fallbackUserId !== userId) {
    throw new Error("stripe owner mismatch");
  }
  const customerId = getStringId(sub.customer);
  if (!customerId) {
    console.warn("[stripe/webhook] subscription missing customer id", { subscriptionId: sub.id });
    return false;
  }

  const priceId = sub.items.data[0]?.price?.id ?? null;
  const plan =
    sub.items.data.length === 1 && !sub.items.has_more && (sub.items.data[0].quantity ?? 1) === 1
      ? inferPlanFromPriceId(priceId)
      : null;
  // A configuration outage must not downgrade existing paying customers.
  if (!plan) {
    getProPriceId("monthly");
    getProPriceId("yearly");
  }
  const nextCurrentPeriodEnd = toIsoOrNull(paidThrough(sub));
  const { data: existing, error: existingError } = await admin
    .from("subscriptions")
    .select(
      "stripe_customer_id, stripe_subscription_id, status, updated_at, first_paid_at, coach_anchor_day",
    )
    .eq("user_id", userId)
    .maybeSingle();

  if (existingError) {
    throw new Error(`failed to load existing subscription: ${existingError.message}`);
  }

  const existingSubscription = existing as {
    stripe_customer_id?: string | null;
    stripe_subscription_id?: string | null;
    status?: string | null;
    updated_at: string;
    first_paid_at?: string | null;
    coach_anchor_day?: number | null;
  } | null;

  const linked = existingSubscription?.stripe_subscription_id;
  if (!plan && linked !== sub.id) return false;
  if (linked && linked !== sub.id) {
    // A late terminal event must not replace another subscription, even
    // during a failed renewal or after a second cancellation.
    if (isTerminalSubscription(sub.status)) return false;
    if (!isTerminalSubscription(existingSubscription?.status))
      throw new Error("multiple open subscriptions");
  }
  if (
    existingSubscription?.stripe_customer_id &&
    existingSubscription.stripe_customer_id !== customerId
  ) {
    throw new Error("stripe customer mismatch");
  }
  // Preserve the billing link for an unrecognized change, but revoke Pro.
  const nextStatus = plan || isTerminalSubscription(sub.status) ? sub.status : "unrecognized_price";
  const firstPaidAt = existingSubscription?.first_paid_at ?? extras?.firstPaidAt ?? null;
  const coachAnchorDay = existingSubscription?.coach_anchor_day ?? extras?.coachAnchorDay ?? null;

  // Different Stripe events and reconciliation can overlap. Never overwrite
  // a newer row or erase the first paid date after a concurrent write.
  if (
    linked === sub.id &&
    isTerminalSubscription(existingSubscription?.status) &&
    !isTerminalSubscription(sub.status)
  )
    return false;
  const previous = existingSubscription?.updated_at;
  const row = {
    user_id: userId,
    stripe_customer_id: customerId,
    stripe_subscription_id: sub.id,
    plan: plan ?? "unknown",
    status: nextStatus,
    current_period_end: nextCurrentPeriodEnd,
    cancel_at_period_end: sub.cancel_at_period_end,
    trial_end: toIsoOrNull(sub.trial_end),
    first_paid_at: firstPaidAt,
    coach_anchor_day: coachAnchorDay,
    updated_at: new Date(
      Math.max(Date.now(), previous ? Date.parse(previous) + 1 : 0),
    ).toISOString(),
  };
  const table = admin.from("subscriptions");
  const { error } = existingSubscription
    ? await table
        .update(row)
        .eq("user_id", userId)
        .eq("updated_at", existingSubscription.updated_at)
        .select("user_id")
        .single()
    : await table.insert(row);

  if (error) {
    if (isForeignKeyViolation(error)) {
      console.warn("[stripe/webhook] subscription user no longer exists; skipping upsert", {
        userId,
        subscriptionId: sub.id,
      });
      return false;
    }
    throw new Error(`failed to save subscription: ${error.message}`);
  }
  return Boolean(plan);
}
