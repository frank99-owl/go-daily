import { createApiResponse } from "@/lib/apiHeaders";
import { constantTimeEqual } from "@/lib/secureCompare";
import { getStripeClient } from "@/lib/stripe/server";
import { getStringId } from "@/lib/stripe/stripeWebhookHelpers";
import { syncSubscription } from "@/lib/stripe/syncSubscription";
import { createServiceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

// Re-read the oldest links first. Updates rotate them out of the batch.
// Checkout attempts cover the gap before the first webhook creates a link.
// Never initiate a charge, cancel a subscription or send mail from this job.
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (
    !secret ||
    !constantTimeEqual(request.headers.get("authorization") ?? "", "Bearer " + secret)
  ) {
    return createApiResponse({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const admin = createServiceClient();
    const stripe = getStripeClient();
    const [links, attempts] = await Promise.all([
      admin
        .from("subscriptions")
        .select("user_id,stripe_subscription_id")
        .not("status", "in", "(canceled,incomplete_expired)")
        .order("updated_at")
        .limit(40),
      admin
        .from("stripe_checkout_attempts")
        .select("user_id,session_id,attempt_id")
        .not("session_id", "is", null)
        .order("created_at")
        .limit(40),
    ]);
    if (links.error || attempts.error) throw new Error("billing lookup failed");
    let failed = 0,
      synced = 0,
      cleared = 0;
    const jobs: Array<() => Promise<void>> = [];
    const seen = new Map<string, string | null>();
    for (const { user_id, stripe_subscription_id } of links.data ?? []) {
      jobs.push(async () => {
        const result = await syncSubscription(admin, stripe, stripe_subscription_id, {
          fallbackUserId: user_id,
        });
        if (result.kind !== "applied") throw new Error("subscription not reconciled");
        seen.set(user_id + ":" + result.sub.id, getStringId(result.sub.customer));
        synced++;
      });
    }
    const drain = async () => {
      while (jobs.length) {
        const results = await Promise.allSettled(jobs.splice(0, 4).map((job) => job()));
        failed += results.filter((r) => r.status === "rejected").length;
      }
    };
    await drain();
    for (const { user_id, session_id, attempt_id } of attempts.data ?? []) {
      jobs.push(async () => {
        const session = await stripe.checkout.sessions.retrieve(session_id);
        if (session.client_reference_id !== user_id) throw new Error("checkout owner mismatch");
        if (session.status === "open") return;
        if (session.status === "complete") {
          const id = getStringId(session.subscription);
          if (!id) throw new Error("subscription missing");
          const customerId = getStringId(session.customer);
          if (!customerId) throw new Error("checkout customer missing");
          const linkedCustomer = seen.get(user_id + ":" + id);
          if (linkedCustomer === undefined) {
            const result = await syncSubscription(admin, stripe, id, {
              fallbackUserId: user_id,
              customerId,
            });
            if (result.kind === "ignored") throw new Error("checkout not reconciled");
            if (result.kind === "applied") synced++;
          } else if (linkedCustomer !== customerId) throw new Error("checkout customer mismatch");
        } else if (session.status !== "expired") return;
        const { error } = await admin
          .from("stripe_checkout_attempts")
          .delete()
          .eq("attempt_id", attempt_id)
          .eq("user_id", user_id);
        if (error) throw new Error("attempt cleanup failed");
        cleared++;
      });
    }
    await drain();
    const counts = { synced, cleared, failed };
    if (failed)
      return createApiResponse(
        { error: "stripe_reconciliation_incomplete", ...counts },
        { status: 503 },
      );
    return createApiResponse(counts);
  } catch {
    return createApiResponse({ error: "stripe_reconciliation_unavailable" }, { status: 503 });
  }
}
