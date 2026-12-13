import { z } from "zod";

import { createApiResponse, parseMutationBody } from "@/lib/apiHeaders";
import { getClientIP } from "@/lib/clientIp";
import { inferLocaleFromReferer, localePath } from "@/lib/i18n/localePath";
import { checkRateLimit, createRateLimiter } from "@/lib/rateLimit";
import { isTerminalSubscription } from "@/lib/stripe/billingStatus";
import { openCheckout } from "@/lib/stripe/checkoutAttempt";
import {
  getProPriceId,
  getStripeClient,
  getStripeTrialDays,
  intervalToPlan,
} from "@/lib/stripe/server";
import { createClient as createServerSupabase } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import type { Locale } from "@/types";

export const runtime = "nodejs";

const rateLimiter = createRateLimiter();

const CheckoutRequestSchema = z.object({
  interval: z.enum(["monthly", "yearly"]),
});

type ExistingSubscriptionRow = {
  status: string | null;
  stripe_subscription_id: string | null;
  stripe_customer_id: string | null;
};

function cancelUrlFromReferer({
  origin,
  referer,
  locale,
}: {
  origin: string;
  referer: string | null;
  locale: Locale;
}): string {
  if (referer) {
    try {
      const url = new URL(referer);
      if (url.origin === origin) return url.toString();
    } catch {
      // ignore
    }
  }
  return `${origin}${localePath(locale, "/account")}`;
}

export async function POST(request: Request) {
  const rawBody = await parseMutationBody(request);
  if (rawBody instanceof Response) return rawBody;

  // Rate limit: 10 requests per minute per IP (payment abuse prevention)
  const ip = getClientIP(request);
  const ipLimit = await checkRateLimit(
    rateLimiter,
    `checkout:${ip}`,
    "[stripe/checkout]",
    undefined,
    false,
  );
  if (ipLimit) return ipLimit;

  const supabase = await createServerSupabase();
  const {
    data: { user },
    error: userErr,
  } = await supabase.auth.getUser();
  if (userErr || !user) {
    return createApiResponse({ error: "unauthenticated" }, { status: 401 });
  }

  const userLimit = await checkRateLimit(
    rateLimiter,
    `checkout:user:${user.id}`,
    "[stripe/checkout]",
    undefined,
    false,
  );
  if (userLimit) return userLimit;

  const parsed = CheckoutRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return createApiResponse({ error: "invalid_request" }, { status: 400 });
  }

  const { interval } = parsed.data;
  const plan = intervalToPlan(interval);

  const { data: existingSubData, error: existingSubError } = await supabase
    .from("subscriptions")
    .select("status, stripe_subscription_id, stripe_customer_id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (existingSubError) {
    console.error("[stripe/checkout] failed to query subscription", {
      userId: user.id,
      message: existingSubError.message,
    });
    return createApiResponse({ error: "subscription_lookup_failed" }, { status: 500 });
  }

  const existingSub = existingSubData as ExistingSubscriptionRow | null;
  if (existingSub && !isTerminalSubscription(existingSub.status)) {
    return createApiResponse({ error: "already_subscribed" }, { status: 409 });
  }
  const existingCustomerId = existingSub?.stripe_customer_id?.trim() || null;

  let stripe: ReturnType<typeof getStripeClient>;
  let priceId: string;
  try {
    stripe = getStripeClient();
    priceId = getProPriceId(interval);
  } catch (error) {
    const err = error as Error;
    console.error("[stripe/checkout] not configured", { message: err.message });
    return createApiResponse({ error: "not_configured" }, { status: 500 });
  }

  const origin = new URL(request.url).origin;
  const locale = inferLocaleFromReferer(request.headers.get("referer"));
  const successUrl = `${origin}${localePath(locale, "/account")}?checkout=success`;
  const cancelUrl = cancelUrlFromReferer({
    origin,
    referer: request.headers.get("referer"),
    locale,
  });

  // One trial per account. The subscriptions row outlives a cancellation, so
  // without this a user could cancel inside the trial and start another one,
  // indefinitely. The pricing page hides the trial line on the same condition.
  const trialDays = existingSub ? 0 : getStripeTrialDays();

  try {
    if (existingSub && (!existingCustomerId || !existingSub.stripe_subscription_id)) {
      return createApiResponse({ error: "subscription_lookup_failed" }, { status: 503 });
    }
    if (existingCustomerId) {
      // A previous checkout may have completed while its webhook was delayed.
      const subscriptions = await stripe.subscriptions.list({
        customer: existingCustomerId,
        status: "all",
        limit: 100,
      });
      if (
        subscriptions.has_more ||
        subscriptions.data.some((sub) => !isTerminalSubscription(sub.status))
      ) {
        return createApiResponse({ error: "already_subscribed" }, { status: 409 });
      }
    }
    const session = await openCheckout({
      admin: createServiceClient(),
      userId: user.id,
      stripe,
      linkedId: existingSub?.stripe_subscription_id ?? null,
      priceId,
      create: (idempotencyKey) =>
        stripe.checkout.sessions.create(
          {
            mode: "subscription",
            line_items: [{ price: priceId, quantity: 1 }],
            success_url: successUrl,
            cancel_url: cancelUrl,
            client_reference_id: user.id,
            ...(existingCustomerId
              ? { customer: existingCustomerId }
              : { customer_email: user.email ?? undefined }),
            metadata: {
              user_id: user.id,
              plan,
            },
            subscription_data: {
              trial_period_days: trialDays > 0 ? trialDays : undefined,
              metadata: {
                user_id: user.id,
                plan,
              },
            },
          },
          { idempotencyKey, maxNetworkRetries: 2 },
        ),
    });
    if (!session) return createApiResponse({ error: "checkout_pending" }, { status: 409 });

    return createApiResponse({ url: session.url });
  } catch {
    console.error("[stripe/checkout] failed");
    return createApiResponse({ error: "checkout_failed" }, { status: 502 });
  }
}
