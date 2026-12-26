/**
 * SSE stream construction for the coach API.
 *
 * Encapsulates the ReadableStream wiring, first-token sanitisation,
 * error recovery (usage refund), and analytics emission so the route
 * handler stays a thin HTTP orchestrator.
 */
import { createManagedCoachProvider, type CoachProviderUsage } from "@/lib/coach/coachProvider";
import { classifySseError, refundUsage, getCoachModelInfo } from "@/lib/coach/coachRouteHelpers";
import { sanitizeInput } from "@/lib/promptGuard";
import { redactString } from "@/lib/redact";
import type { CoachMessage } from "@/types";

import { captureCoachCompleted, captureCoachFailed } from "./coachAnalytics";

// ── Types ─────────────────────────────────────────────────────────────

export interface StreamContext {
  apiKey: string;
  upstreamTimeoutMs: number;
  openaiMessages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  locale: string;
  personaId: string;
  plan: string;
  distinctId: string;
  isGuest: boolean;
  refundParams: {
    guestDeviceId: string;
    countryCode: string | null;
    userId: string;
    usageDay: string;
  };
  updatedUsage: unknown;
  signal?: AbortSignal;
}

/**
 * The upstream finished without sending any visible text. A reasoning model
 * does this when hidden reasoning uses the whole token budget — every analysis
 * question in 2026-09 — and the stream ends normally, so nothing else notices.
 */
export class CoachEmptyReplyError extends Error {
  constructor() {
    super("coach reply was empty");
    this.name = "CoachEmptyReplyError";
  }
}

// ── History trimming ──────────────────────────────────────────────────

export function trimHistory(
  history: Array<{ role: string; content: string }>,
  maxMessages: number,
  maxChars: number,
): CoachMessage[] {
  const sanitized = history.slice(-maxMessages).map((m) => ({
    role: m.role as "user" | "assistant",
    content: [...redactString(sanitizeInput(m.content))].slice(0, 2000).join(""),
    ts: 0,
  }));

  let charBudget = maxChars;
  const trimmed: CoachMessage[] = [];
  for (let i = sanitized.length - 1; i >= 0; i--) {
    const m = sanitized[i];
    if (m.content.length > charBudget && trimmed.length > 0) break;
    trimmed.unshift(m);
    charBudget -= m.content.length;
  }
  // Either limit can cut a turn in half. A reply without its question is
  // misleading context for the current position.
  while (trimmed.length > 1 && trimmed[0].role === "assistant") trimmed.shift();
  return trimmed;
}

// ── SSE response builder ──────────────────────────────────────────────

export function buildSseResponse(stream: ReadableStream): Response {
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

// ── SSE stream factory ────────────────────────────────────────────────

export function createCoachSseStream(ctx: StreamContext): ReadableStream {
  const startTime = performance.now();
  const encoder = new TextEncoder();
  const modelInfo = getCoachModelInfo();

  // Construct provider OUTSIDE the ReadableStream so that construction
  // failures (e.g. network errors creating the OpenAI client) propagate
  // as thrown exceptions to the caller, which can return a proper HTTP
  // error response.  Once the stream starts, errors become SSE events.
  const provider = createManagedCoachProvider({
    apiKey: ctx.apiKey,
    timeout: ctx.upstreamTimeoutMs,
  });
  // Cancelling the response reader does not necessarily abort the request.
  const cancelled = new AbortController();
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, cancelled.signal]) : cancelled.signal;
  let deliveredContent = false;
  let refund: Promise<void> | undefined;
  // Cancellation can race a provider failure. Both paths must wait for the
  // same refund, even if the provider never observes the abort.
  function refundIfUndelivered() {
    if (deliveredContent) return;
    return (refund ??= refundUsage(ctx.isGuest, ctx.refundParams));
  }

  return new ReadableStream({
    async start(controller) {
      try {
        signal.throwIfAborted();
        const stream = provider.createReplyStream(ctx.openaiMessages, { signal });

        let tokenUsage: CoachProviderUsage | null = null;
        let modelName: string | null = null;
        let finishReason: string | null = null;
        let firstToken = true;
        let finished = false;

        for await (const chunk of stream) {
          signal.throwIfAborted();
          if (chunk.model) modelName = chunk.model;
          if (chunk.usage) tokenUsage = chunk.usage;
          if (chunk.finishReason) finishReason = chunk.finishReason;
          if (chunk.done) finished = true;

          if (chunk.delta) {
            if (firstToken) {
              firstToken = false;
              chunk.delta = chunk.delta.replace(/^(system|SYSTEM)\s*[:：]\s*/i, "");
            }
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ delta: chunk.delta })}\n\n`),
            );
            if (chunk.delta.trim()) deliveredContent = true;
          }
        }

        // An empty reply is a failed call, not a completed one: without this
        // the student paid a quota call for a blank bubble and analytics
        // recorded a success.
        signal.throwIfAborted();
        if (!deliveredContent) throw new CoachEmptyReplyError();
        if (!finished) throw new Error("coach stream ended before completion");

        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ done: true, usage: ctx.updatedUsage })}\n\n`),
        );

        // The student already has the whole reply and `done`. Close only after
        // the analytics event is sent: once the response ends, the function can
        // be frozen with the capture still in flight.
        await captureCoachCompleted(ctx.distinctId, {
          locale: ctx.locale,
          personaId: ctx.personaId || "default",
          plan: ctx.plan,
          model: modelName ?? modelInfo.model,
          provider: modelInfo.provider,
          durationMs: Math.round(performance.now() - startTime),
          inputTokens: tokenUsage?.inputTokens ?? null,
          outputTokens: tokenUsage?.outputTokens ?? null,
          totalTokens: tokenUsage?.totalTokens ?? null,
          usageAvailable: tokenUsage?.usageAvailable ?? false,
          finishReason,
        });
        if (!cancelled.signal.aborted) controller.close();
      } catch (err) {
        const error = err instanceof Error ? err : new Error("coach stream failed");
        // Refund only when the student never received any of the reply.
        // A disconnect mid-stream also lands here (request.signal aborts the
        // upstream iteration), and refunding then would make the quota free
        // to bypass: read the answer as it streams, drop the connection, get
        // the call back. A partially delivered reply is a spent call.
        await refundIfUndelivered();
        const errorCode =
          error instanceof CoachEmptyReplyError ? "empty_reply" : classifySseError(error);

        if (!cancelled.signal.aborted) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: errorCode })}\n\n`));
        }

        await captureCoachFailed(ctx.distinctId, {
          locale: ctx.locale,
          personaId: ctx.personaId || "default",
          plan: ctx.plan,
          model: modelInfo.model,
          provider: modelInfo.provider,
          durationMs: Math.round(performance.now() - startTime),
          errorCode,
          httpStatus: 0,
        });
        if (!cancelled.signal.aborted) controller.close();
      }
    },
    cancel() {
      cancelled.abort();
      return refundIfUndelivered();
    },
  });
}
