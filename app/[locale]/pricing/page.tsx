import type { Metadata } from "next";

import type { ViewerPlan } from "@/lib/entitlements";
import { resolveViewerPlan } from "@/lib/entitlementsServer";
import { getMessages, publicPageMetadata } from "@/lib/i18n/metadata";
import { isTerminalSubscription } from "@/lib/stripe/billingStatus";
import { getStripeTrialDays } from "@/lib/stripe/server";
import { isAuthSessionMissingError } from "@/lib/supabase/authErrors";
import { createClient } from "@/lib/supabase/server";
import type { Locale } from "@/types";

import { PricingClient } from "./PricingClient";

// Subscription status is per-request — avoid prerender caching so pro users
// see the "Manage subscription" CTA instead of the stale checkout buttons.
export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: Locale }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = getMessages(locale);
  return publicPageMetadata(locale, "/pricing", t.metadata.pricing);
}

export default async function PricingPage({ params }: { params: Promise<{ locale: Locale }> }) {
  const { locale } = await params;

  let viewerPlan: ViewerPlan = "guest";
  let hasBillingPortal = false;
  let billingPending = false;
  let billingUnavailable = false;
  // Avoid promising a trial when a lookup could not confirm eligibility.
  let trialAvailable = false;

  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: userErr,
    } = await supabase.auth.getUser();

    if (userErr && !isAuthSessionMissingError(userErr)) {
      billingUnavailable = true;
      console.error("[pricing] failed to fetch user");
    } else if (!user) {
      trialAvailable = true;
    }

    if (user) {
      const { data: subscription, error: subErr } = await supabase
        .from("subscriptions")
        .select("status, current_period_end, stripe_customer_id")
        .eq("user_id", user.id)
        .maybeSingle();
      if (subErr) {
        billingUnavailable = true;
        console.error("[pricing] failed to read subscription");
      }
      viewerPlan = await resolveViewerPlan({
        user,
        subscriptionStatus: subscription?.status ?? null,
        subscriptionCurrentPeriodEnd: subscription?.current_period_end ?? null,
        email: user.email,
        requireGrantCheck: true,
      });
      hasBillingPortal = Boolean(subscription?.stripe_customer_id);
      billingPending = Boolean(subscription && !isTerminalSubscription(subscription.status));
      trialAvailable = !userErr && !subscription && !subErr && viewerPlan === "free";
    }
  } catch {
    billingUnavailable = true;
    console.error("[pricing] supabase check failed");
  }

  return (
    <div className="mx-auto max-w-3xl px-4 pb-16 pt-24 sm:px-6 sm:pt-32">
      <PricingClient
        viewerPlan={viewerPlan}
        locale={locale}
        hasBillingPortal={hasBillingPortal}
        trialDays={trialAvailable ? getStripeTrialDays() : 0}
        billingPending={billingPending}
        billingUnavailable={billingUnavailable}
      />
    </div>
  );
}
