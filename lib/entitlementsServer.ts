import type { User } from "@supabase/supabase-js";

import { createServiceClient } from "@/lib/supabase/service";

import { getViewerPlan, type ViewerPlan } from "./entitlements";

type ServiceClient = ReturnType<typeof createServiceClient>;

/**
 * Server-side plan resolution that also checks manual_grants.
 * Use this in API routes and server components instead of getViewerPlan.
 */
export async function resolveViewerPlan({
  user,
  subscriptionStatus,
  subscriptionCurrentPeriodEnd,
  email,
  admin,
  now = new Date(),
  requireGrantCheck = false,
}: {
  user: Pick<User, "id"> | null;
  subscriptionStatus: string | null | undefined;
  subscriptionCurrentPeriodEnd?: string | null;
  email?: string | null;
  admin?: ServiceClient;
  now?: Date;
  /** A purchase screen must not treat an unknown manual grant as a Free account. */
  requireGrantCheck?: boolean;
}): Promise<ViewerPlan> {
  const basePlan = getViewerPlan({
    user,
    subscriptionStatus,
    subscriptionCurrentPeriodEnd,
    now,
  });
  if (basePlan === "pro") return "pro";
  if (!user || !email) return basePlan;

  try {
    const serviceClient = admin ?? createServiceClient();
    const { data, error } = await serviceClient
      .from("manual_grants")
      .select("expires_at")
      .eq("email", email.toLowerCase())
      .maybeSingle();

    if (error) throw error;
    if (data && new Date(data.expires_at) > now) {
      return "pro";
    }
  } catch {
    if (requireGrantCheck) throw new Error("manual_grant_lookup_failed");
    // All other entitlement checks retain the conservative base plan.
  }

  return basePlan;
}
