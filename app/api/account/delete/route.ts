/**
 * POST /api/account/delete — permanently delete the currently-signed-in user.
 *
 * Flow:
 *   1. Read the session via the server-side Supabase client (cookie-backed).
 *   2. Cancel any linked Stripe subscription before deleting the account.
 *   3. Use the service-role client to call `auth.admin.deleteUser`.
 *   4. DB triggers on `auth.users` cascade-delete rows in our tables
 *      (profiles, attempts, coach_usage, subscriptions, srs_cards,
 *      user_devices). See supabase/migrations/0001_init.sql.
 *   5. Return `{ ok: true }`; the client will then call auth.signOut() to
 *      drop the local session cookies.
 *
 * Security:
 *   - Only deletes the caller's own user id — the service-role key is
 *     never exposed to the browser and the user id is taken from the
 *     server-side session, not the request body.
 *   - GET / PUT / DELETE are rejected; only POST with same-origin cookie
 *     credentials is accepted.
 */
import { createApiResponse } from "@/lib/apiHeaders";
import { checkRateLimit, createRateLimiter } from "@/lib/rateLimit";
import { isSameOriginMutationRequest } from "@/lib/requestSecurity";
import { isTerminalSubscription } from "@/lib/stripe/billingStatus";
import { closeCheckoutForDeletion } from "@/lib/stripe/checkoutAttempt";
import { getStripeClient } from "@/lib/stripe/server";
import { createClient as createServerSupabase } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";

const rateLimiter = createRateLimiter();

type SubscriptionRow = {
  stripe_subscription_id: string | null;
  status: string | null;
};

function isMissingStripeResource(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const maybe = error as { code?: unknown; statusCode?: unknown; raw?: { code?: unknown } };
  return maybe.code === "resource_missing" || maybe.raw?.code === "resource_missing";
}

async function readSubscription(
  admin: ReturnType<typeof createServiceClient>,
  userId: string,
): Promise<SubscriptionRow | null | Response> {
  try {
    const { data, error } = await admin
      .from("subscriptions")
      .select("stripe_subscription_id, status")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    return data as SubscriptionRow | null;
  } catch {
    return createApiResponse({ error: "subscription_lookup_failed" }, { status: 500 });
  }
}

async function cancelLinkedStripeSubscription({
  admin,
  userId,
}: {
  admin: ReturnType<typeof createServiceClient>;
  userId: string;
}): Promise<Response | null> {
  const subscription = await readSubscription(admin, userId);
  if (subscription instanceof Response) return subscription;
  const subscriptionId = subscription?.stripe_subscription_id?.trim();
  try {
    if (!(await closeCheckoutForDeletion(admin, userId, getStripeClient, subscriptionId ?? null))) {
      return createApiResponse({ error: "checkout_pending" }, { status: 409 });
    }
  } catch {
    return createApiResponse({ error: "checkout_lookup_failed" }, { status: 503 });
  }

  // Reconciliation can link a completed checkout and remove its attempt
  // between our first read and the checkout check. Retry from a fresh view
  // before taking either irreversible action if the link or status changed.
  const current = await readSubscription(admin, userId);
  if (current instanceof Response) return current;
  if (
    current?.stripe_subscription_id?.trim() !== subscriptionId ||
    current?.status !== subscription?.status
  ) {
    return createApiResponse({ error: "checkout_pending" }, { status: 409 });
  }
  if (!subscriptionId || isTerminalSubscription(current?.status)) return null;

  let stripe: ReturnType<typeof getStripeClient>;
  try {
    stripe = getStripeClient();
  } catch (error) {
    const err = error as Error;
    console.error("[account/delete] Stripe not configured", { userId, message: err.message });
    return createApiResponse({ error: "stripe_not_configured" }, { status: 500 });
  }

  try {
    await stripe.subscriptions.cancel(subscriptionId);
  } catch (error) {
    if (isMissingStripeResource(error)) {
      console.warn("[account/delete] linked Stripe subscription was already missing", {
        userId,
        subscriptionId,
      });
      return null;
    }

    const err = error as Error;
    console.error("[account/delete] failed to cancel Stripe subscription", {
      userId,
      subscriptionId,
      message: err.message,
    });
    return createApiResponse({ error: "subscription_cancel_failed" }, { status: 502 });
  }

  return null;
}

export async function POST(request: Request) {
  if (!isSameOriginMutationRequest(request)) {
    return createApiResponse({ error: "forbidden" }, { status: 403 });
  }

  const supabase = await createServerSupabase();
  const {
    data: { user },
    error: userErr,
  } = await supabase.auth.getUser();

  if (userErr || !user) {
    return createApiResponse({ error: "unauthenticated" }, { status: 401 });
  }

  // Rate limit: 5 requests per hour per user (destructive action)
  const limitRes = await checkRateLimit(rateLimiter, `delete:${user.id}`, "[account/delete]");
  if (limitRes) return limitRes;

  const admin = createServiceClient();
  const cancelError = await cancelLinkedStripeSubscription({ admin, userId: user.id });
  if (cancelError) return cancelError;

  const { error } = await admin.auth.admin.deleteUser(user.id);
  if (error) {
    // Surface only a generic message; the detail is in server logs.
    console.error("[api/account/delete] deleteUser failed", {
      userId: user.id,
      error: error.message,
    });
    return createApiResponse({ error: "delete_failed" }, { status: 500 });
  }

  return createApiResponse({ ok: true });
}
