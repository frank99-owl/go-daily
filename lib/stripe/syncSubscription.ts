import type Stripe from "stripe";

import type { createServiceClient } from "@/lib/supabase/service";

import { isTerminalSubscription } from "./billingStatus";
import { getProPriceId, inferPlanFromPriceId } from "./server";
import { getStringId, paidThrough, toIsoOrNull } from "./stripeWebhookHelpers";

const FOREIGN_KEY_VIOLATION = "23503";
function isForeignKeyViolation(error: { code?: string } | null | undefined): boolean {
  return error?.code === FOREIGN_KEY_VIOLATION;
}

type SyncResult =
  | { kind: "applied"; sub: Stripe.Subscription; previouslyPaid: boolean }
  | { kind: "ignored" | "both_terminal" };

type SubscriptionRow = {
  user_id: string;
  stripe_customer_id: string;
  stripe_subscription_id: string;
  status: string;
  updated_at: string;
  first_paid_at: string | null;
  coach_anchor_day: number | null;
};

export async function syncSubscription(
  admin: ReturnType<typeof createServiceClient>,
  stripe: Stripe,
  subscriptionId: string,
  options: {
    fallbackUserId?: string | null;
    customerId?: string | null;
    firstPaidAt?: string | null;
    coachAnchorDay?: number | null;
  } = {},
): Promise<SyncResult> {
  const { fallbackUserId } = options;
  let expectedCustomerId = options.customerId;
  // A signed customer ID locates a row, never establishes its owner. When
  // neither key is available, discover the customer and discard that snapshot.
  if (!fallbackUserId && !expectedCustomerId) {
    expectedCustomerId = getStringId(
      (await stripe.subscriptions.retrieve(subscriptionId)).customer,
    );
  }
  const lookupId = fallbackUserId || expectedCustomerId;
  if (!lookupId) return { kind: "ignored" };

  // The version used for the conditional update must predate the Stripe read.
  // Otherwise a slow response could overwrite a newer webhook or cron write.
  const { data: existingSubscription, error: existingError } = await admin
    .from("subscriptions")
    .select(
      "user_id, stripe_customer_id, stripe_subscription_id, status, updated_at, first_paid_at, coach_anchor_day",
    )
    .eq(fallbackUserId ? "user_id" : "stripe_customer_id", lookupId)
    .maybeSingle<SubscriptionRow>();
  if (existingError) {
    throw new Error(`failed to load existing subscription: ${existingError.message}`);
  }

  // Events can arrive out of order. Only write Stripe's current subscription.
  const sub = await stripe.subscriptions.retrieve(subscriptionId);
  if (sub.id !== subscriptionId) throw new Error("stripe subscription mismatch");
  const userId = sub.metadata?.user_id || fallbackUserId;
  if (!userId) {
    console.warn("[stripe/webhook] subscription missing metadata.user_id", {
      subscriptionId: sub.id,
    });
    return { kind: "ignored" };
  }

  if (
    (fallbackUserId && fallbackUserId !== userId) ||
    (existingSubscription && existingSubscription.user_id !== userId)
  ) {
    throw new Error("stripe owner mismatch");
  }
  const customerId = getStringId(sub.customer);
  if (expectedCustomerId && customerId !== expectedCustomerId)
    throw new Error("stripe customer mismatch");
  if (!customerId) {
    console.warn("[stripe/webhook] subscription missing customer id", { subscriptionId: sub.id });
    return { kind: "ignored" };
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
  const linked = existingSubscription?.stripe_subscription_id;
  if (!plan && linked !== sub.id) return { kind: "ignored" };
  if (linked && linked !== sub.id) {
    // A late terminal event must not replace another subscription, even
    // during a failed renewal or after a second cancellation.
    if (isTerminalSubscription(sub.status)) {
      // A completed checkout for the same customer can be retired without
      // replacing the previous, also terminal, link.
      return {
        kind:
          isTerminalSubscription(existingSubscription?.status) &&
          existingSubscription?.stripe_customer_id === customerId
            ? "both_terminal"
            : "ignored",
      };
    }
    if (!isTerminalSubscription(existingSubscription?.status))
      throw new Error("multiple open subscriptions");
  }
  if (
    existingSubscription?.stripe_customer_id &&
    existingSubscription.stripe_customer_id !== customerId
  ) {
    throw new Error("stripe customer mismatch");
  }
  // A lookup by user can miss a customer linked to another account. This
  // check can veto an insert, never supply a newer version for an update.
  if (fallbackUserId && !existingSubscription) {
    const { data: owner, error } = await admin
      .from("subscriptions")
      .select("user_id")
      .eq("stripe_customer_id", customerId)
      .maybeSingle();
    if (error) throw new Error("failed to check stripe customer owner");
    if (owner) throw new Error("stripe customer already linked");
  }
  // Preserve the billing link for an unrecognized change, but revoke Pro.
  const nextStatus = plan || isTerminalSubscription(sub.status) ? sub.status : "unrecognized_price";
  const payment = plan ? options : undefined;
  const firstPaidAt = existingSubscription?.first_paid_at ?? payment?.firstPaidAt ?? null;
  const coachAnchorDay = existingSubscription?.coach_anchor_day ?? payment?.coachAnchorDay ?? null;

  // Different Stripe events and reconciliation can overlap. Never overwrite
  // a newer row or erase the first paid date after a concurrent write.
  if (
    linked === sub.id &&
    isTerminalSubscription(existingSubscription?.status) &&
    !isTerminalSubscription(sub.status)
  )
    return { kind: "ignored" };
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
      return { kind: "ignored" };
    }
    throw new Error(`failed to save subscription: ${error.message}`);
  }
  return plan
    ? { kind: "applied", sub, previouslyPaid: existingSubscription?.first_paid_at != null }
    : { kind: "ignored" };
}
