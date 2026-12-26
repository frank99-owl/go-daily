import type Stripe from "stripe";

import { createApiResponse, readRequestBodyBytes } from "@/lib/apiHeaders";
import { getStripeClient } from "@/lib/stripe/server";
import {
  claimStripeEvent,
  markStripeEventFailed,
  markStripeEventProcessed,
  type StripeEventClaim,
} from "@/lib/stripe/stripeEventStore";
import {
  captureInvoicePaid,
  capturePaymentFailed,
  captureSubscriptionCanceled,
  captureTrialStarted,
} from "@/lib/stripe/stripeWebhookAnalytics";
import {
  sendPaymentFailedNotice,
  sendSubscriptionStartedNotice,
} from "@/lib/stripe/stripeWebhookEmail";
import { anchorDayFromIso, getStringId, toIsoOrNull } from "@/lib/stripe/stripeWebhookHelpers";
import { syncSubscription } from "@/lib/stripe/syncSubscription";
import { createServiceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";

// Event claiming uses the stripe_events table for idempotent processing.
const MAX_WEBHOOK_BODY_BYTES = 1_000_000;

// ── POST handler ──────────────────────────────────────────────────────

export async function POST(request: Request) {
  let stripe: ReturnType<typeof getStripeClient>;
  try {
    stripe = getStripeClient();
  } catch (error) {
    const err = error as Error;
    console.error("[stripe/webhook] not configured", { message: err.message });
    return createApiResponse({ error: "not_configured" }, { status: 500 });
  }

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  const signature = request.headers.get("stripe-signature");

  if (!webhookSecret) {
    console.error("[stripe/webhook] missing STRIPE_WEBHOOK_SECRET");
    return createApiResponse({ error: "not_configured" }, { status: 500 });
  }

  if (!signature) {
    return createApiResponse({ error: "missing_signature" }, { status: 400 });
  }

  const rawBody = await readRequestBodyBytes(request, MAX_WEBHOOK_BODY_BYTES, "payload_too_large");
  if (rawBody instanceof Response) return rawBody;
  const body = Buffer.from(rawBody);

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
  } catch {
    console.warn("[stripe/webhook] signature verification failed");
    return createApiResponse({ error: "invalid_signature" }, { status: 400 });
  }

  const admin = createServiceClient();

  let claim: StripeEventClaim;
  try {
    claim = await claimStripeEvent(admin, event);
  } catch (error) {
    const err = error as Error;
    console.error("[stripe/webhook] event claim failed", {
      eventId: event.id,
      message: err.message,
    });
    return createApiResponse({ error: "event_claim_failed" }, { status: 500 });
  }

  if (claim === "duplicate") {
    return createApiResponse({ ok: true, duplicate: true });
  }
  if (claim === "in_progress") {
    return createApiResponse({ error: "event_in_progress" }, { status: 503 });
  }

  let afterProcessed: (() => Promise<void>) | null = null;

  try {
    switch (event.type) {
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const snapshot = event.data.object;
        const result = await syncSubscription(admin, stripe, snapshot.id, {
          customerId: getStringId(snapshot.customer),
        });
        if (result.kind === "applied" && event.type === "customer.subscription.deleted") {
          await captureSubscriptionCanceled(result.sub);
        }
        break;
      }
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        const subscriptionId = getStringId(session.subscription);
        if (!subscriptionId) break;
        const customerId = getStringId(session.customer);
        if (session.customer && !customerId) throw new Error("checkout customer mismatch");
        const result = await syncSubscription(admin, stripe, subscriptionId, {
          fallbackUserId: session.client_reference_id,
          customerId,
        });
        if (result.kind !== "applied") break;
        const { sub } = result;
        if (sub.status !== "active" && sub.status !== "trialing") break;
        await captureTrialStarted(sub, session.client_reference_id);
        afterProcessed = () =>
          sendSubscriptionStartedNotice({
            admin,
            sub,
            fallbackUserId: session.client_reference_id,
          });
        break;
      }
      case "invoice.paid": {
        const invoice = event.data.object as Stripe.Invoice;
        const subscriptionId = invoiceSubscriptionId(invoice);
        if (!subscriptionId) break;
        if (typeof invoice.amount_paid === "number" && invoice.amount_paid <= 0) break;
        const firstPaidAt = invoicePaidAt(invoice);
        const result = await syncSubscription(admin, stripe, subscriptionId, {
          customerId: getStringId(invoice.customer),
          firstPaidAt,
          coachAnchorDay: anchorDayFromIso(firstPaidAt),
        });
        if (result.kind !== "applied") break;
        await captureInvoicePaid(result.sub, invoice, result.previouslyPaid ? null : firstPaidAt);
        break;
      }
      case "invoice.payment_failed": {
        const invoice = event.data.object as Stripe.Invoice;
        const subscriptionId = invoiceSubscriptionId(invoice);
        if (!subscriptionId) break;
        const result = await syncSubscription(admin, stripe, subscriptionId, {
          customerId: getStringId(invoice.customer),
        });
        // Stored with the status Stripe reports. Forcing `past_due` here
        // marked a subscription whose first payment failed (`incomplete`, never
        // paid) as inside the grace, and downgraded one that had already
        // recovered when this event was retried late.
        if (result.kind !== "applied") break;
        const { sub } = result;
        if (sub.status !== "past_due" && sub.status !== "unpaid" && sub.status !== "incomplete")
          break;
        await capturePaymentFailed(sub, result.previouslyPaid);
        afterProcessed = () => sendPaymentFailedNotice({ admin, sub });
        break;
      }
      default:
        break;
    }

    await markStripeEventProcessed(admin, event.id);

    if (afterProcessed) {
      try {
        await afterProcessed();
      } catch (error) {
        console.warn("[stripe/webhook] post-process action skipped", error);
      }
    }

    return createApiResponse({ ok: true });
  } catch (error) {
    const err = error as Error;
    console.error("[stripe/webhook] handler failed", { eventId: event.id, message: err.message });
    await markStripeEventFailed(admin, event.id, err.message);
    return createApiResponse({ error: "handler_failed" }, { status: 500 });
  }
}

// ── Invoice helpers ───────────────────────────────────────────────────

function invoicePaidAt(invoice: Stripe.Invoice): string | null {
  const paidAt =
    typeof invoice.status_transitions?.paid_at === "number"
      ? invoice.status_transitions.paid_at
      : typeof invoice.created === "number"
        ? invoice.created
        : null;
  return toIsoOrNull(paidAt);
}

function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const parentSubscription = invoice.parent?.subscription_details?.subscription;
  if (parentSubscription) return getStringId(parentSubscription);

  const legacyInvoice = invoice as Stripe.Invoice & { subscription?: unknown };
  return getStringId(legacyInvoice.subscription);
}
