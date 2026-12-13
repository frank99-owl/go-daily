/** Losing Pro access does not mean Stripe has stopped collecting payment. */
export function isTerminalSubscription(status: string | null | undefined) {
  return status === "canceled" || status === "incomplete_expired";
}
