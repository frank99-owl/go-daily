"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { CoachPersonaSelector } from "@/components/CoachPersonaSelector";
import { LocalizedLink } from "@/components/LocalizedLink";
import { useCurrentUser } from "@/lib/auth/auth";
import { getOrCreateDeviceId } from "@/lib/auth/deviceId";
import { type CoachErrorCode, isCoachErrorCode } from "@/lib/coach/coachErrorCodes";
import { prepareCoachRequest } from "@/lib/coach/coachRequest";
import { DEFAULT_PERSONA, type PersonaId } from "@/lib/coach/personas";
import { useLocale } from "@/lib/i18n/i18n";
import { track } from "@/lib/posthog/events";
import type { CoachQuotaAnalyticsState } from "@/lib/posthog/eventTypes";
import {
  GUARD_REJECTION_CODES,
  type GuardRejectionCode,
  isGuardRejectionCode,
} from "@/lib/promptGuardCodes";
import type { CoachMessage, Coord, PublicCoachAccess } from "@/types";

type Props = {
  puzzleId: string;
  userMove: Coord;
  coachAccess?: PublicCoachAccess;
  suggestedPrompts?: string[];
  suggestedPromptSource?: "result" | "onboarding_result";
};

type CoachError =
  | { kind: CoachErrorCode }
  | { kind: "generic"; message: string; partial?: string }
  // The message never reached the model, so there is nothing to retry —
  // the user has to edit the text first.
  | { kind: "blocked"; message: string };
type CoachQuotaState = "checking" | "available" | "near-limit" | "unavailable" | "unknown";

type CoachUsageSnapshot = {
  dailyRemaining?: number;
  monthlyRemaining?: number;
};

const PERSONA_SWITCH_DELAY_MS = 300;
const LOW_QUOTA_THRESHOLD = 2;

function timestampMs(): number {
  return Date.now();
}

function loadHistory(key: string | null): CoachMessage[] {
  if (!key) return [];
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return [];
    const saved: unknown = JSON.parse(raw);
    if (!Array.isArray(saved) || saved.length % 2 !== 0) return [];
    return saved.every(
      (message, i) =>
        message?.role === (i % 2 ? "assistant" : "user") &&
        typeof message.content === "string" &&
        Number.isFinite(message.ts),
    )
      ? saved
      : [];
  } catch {
    return [];
  }
}

export function CoachDialogue(props: Props) {
  const { t, locale } = useLocale();
  const { user, loading, error } = useCurrentUser();
  if (loading) {
    return (
      <section data-coach-section role="status" className="p-4 text-sm text-white/60">
        {t.result.coachStatusLoading}
      </section>
    );
  }

  // The old keys have no owner. Never load or migrate them to a new account.
  // If auth is unavailable, allow the existing guest experience in memory
  // without reading from or writing to any account or guest storage.
  const ephemeral = !user && !!error;
  const sessionKey = JSON.stringify([user?.id ?? null, props.puzzleId, locale, ephemeral]);
  return (
    <CoachSession
      key={sessionKey}
      {...props}
      sessionKey={ephemeral ? null : sessionKey}
      isGuest={!user}
    />
  );
}

function CoachSession({
  sessionKey,
  isGuest,
  ...props
}: Props & { sessionKey: string | null; isGuest: boolean }) {
  const { t, locale } = useLocale();
  const { coachAccess, suggestedPromptSource = "result" } = props;
  const [personaId, setPersonaId] = useState<PersonaId>(DEFAULT_PERSONA.id);
  const [switching, setSwitching] = useState(false);
  const [quotaState, setQuotaState] = useState<CoachQuotaState>(
    coachAccess?.capabilities.fullCoach ? "checking" : "unknown",
  );
  const openedTrackedRef = useRef(false);
  const quotaTrackedRef = useRef<CoachQuotaState | null>(null);
  const canUseCoach = coachAccess?.capabilities.fullCoach ?? true;
  const contentTier = coachAccess?.contentTier ?? "coach-ready";
  const capabilityText = getCapabilityText(t.result, coachAccess);
  const quotaText = getQuotaText(t.result, quotaState, canUseCoach);

  useEffect(() => {
    if (!switching) return;
    const timer = setTimeout(() => setSwitching(false), PERSONA_SWITCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [personaId, switching]);

  useEffect(() => {
    if (openedTrackedRef.current) return;
    openedTrackedRef.current = true;
    track("coach_opened", {
      locale,
      source: suggestedPromptSource,
      contentTier,
    });
  }, [contentTier, locale, suggestedPromptSource]);

  useEffect(() => {
    if (!coachAccess || !canUseCoach) return;

    const controller = new AbortController();
    async function loadCoachUsage() {
      setQuotaState("checking");
      try {
        const headers: Record<string, string> = {};
        const deviceId = getOrCreateDeviceId();
        headers[isGuest ? "x-go-daily-guest-device-id" : "x-go-daily-device-id"] = deviceId;
        const res = await fetch("/api/coach", {
          method: "GET",
          credentials: "include",
          cache: "no-store",
          headers,
          signal: controller.signal,
        });

        if (!res.ok) {
          setQuotaState("unavailable");
          return;
        }

        const data = (await res.json()) as { usage?: CoachUsageSnapshot | null };
        const usage = data.usage;
        if (!usage) {
          setQuotaState("unknown");
          return;
        }

        setQuotaState(getQuotaStateFromUsage(usage));
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return;
        setQuotaState("unknown");
      }
    }

    void loadCoachUsage();
    return () => controller.abort();
  }, [coachAccess, canUseCoach, isGuest]);

  useEffect(() => {
    if (!canUseCoach || quotaState === "checking" || quotaTrackedRef.current === quotaState) return;
    quotaTrackedRef.current = quotaState;
    track("coach_quota_state_seen", {
      locale,
      source: suggestedPromptSource,
      contentTier,
      result: quotaState as CoachQuotaAnalyticsState,
    });
  }, [canUseCoach, contentTier, locale, quotaState, suggestedPromptSource]);

  return (
    <section
      data-coach-section
      className="rounded-xl border border-[color:var(--color-line)] bg-white/5 backdrop-blur-sm overflow-hidden text-left"
    >
      <header className="px-4 py-2 border-b border-[color:var(--color-line)] flex items-center justify-between min-h-[56px]">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-[color:var(--color-accent)] animate-pulse" />
          <div>
            <h2 className="text-sm font-medium text-white">{t.result.coachTitle}</h2>
            {coachAccess && (
              <div className="mt-1 flex flex-wrap gap-1.5">
                <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] text-white/55">
                  {capabilityText}
                </span>
                <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] text-white/55">
                  {quotaText}
                </span>
              </div>
            )}
          </div>
        </div>
        {canUseCoach && (
          <CoachPersonaSelector
            selectedId={personaId}
            onSelect={(id) => {
              if (id === personaId) return;
              setSwitching(true);
              setPersonaId(id);
            }}
          />
        )}
      </header>

      <CoachThread
        {...props}
        key={personaId}
        historyKey={sessionKey && `go-daily.coach.v2.${sessionKey}.${personaId}`}
        personaId={personaId}
        isGuest={isGuest}
        switching={switching}
        setQuotaState={setQuotaState}
      />
    </section>
  );
}

function CoachThread({
  puzzleId,
  userMove,
  coachAccess,
  suggestedPrompts = [],
  suggestedPromptSource = "result",
  historyKey,
  personaId,
  isGuest,
  switching,
  setQuotaState,
}: Props & {
  historyKey: string | null;
  personaId: PersonaId;
  isGuest: boolean;
  switching: boolean;
  setQuotaState: (state: CoachQuotaState) => void;
}) {
  const { t, locale } = useLocale();
  const pathname = usePathname();
  const [messages, setMessages] = useState(() => loadHistory(historyKey));
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [streamingContent, setStreamingContent] = useState("");
  const [error, setError] = useState<CoachError | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const canUseCoach = coachAccess?.capabilities.fullCoach ?? true;
  const contentTier = coachAccess?.contentTier ?? "coach-ready";
  const suggestedQuestions = buildSuggestedQuestions({
    result: t.result,
    coachAccess,
    suggestedPrompts,
  });
  const restrictedText = getRestrictedText(t.result, coachAccess);

  // Auto-scroll to the newest content. During streaming we follow instantly:
  // a smooth scroll would be restarted on every token and visibly stutter.
  // Smooth scrolling is reserved for finalized messages, and skipped when the
  // user prefers reduced motion.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const isStreaming = pending || streamingContent.length > 0;
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: isStreaming || prefersReducedMotion ? "auto" : "smooth",
    });
  }, [messages.length, pending, streamingContent]);

  // Every identity, puzzle, locale and mentor owns a separate thread.
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      const current = abortRef.current;
      abortRef.current = null;
      current?.abort();
    };
  }, []);

  async function requestReply(
    history: CoachMessage[],
    promptSource: "result" | "onboarding_result" | "composer",
  ) {
    if (!canUseCoach || abortRef.current) return;
    const question = history.at(-1);
    if (question?.role !== "user") return;

    const rejectQuestion = (code: GuardRejectionCode) => {
      track("coach_error_shown", { locale, source: promptSource, contentTier, result: code });
      setError({
        kind: "blocked",
        message:
          code === GUARD_REJECTION_CODES.MESSAGE_TOO_LONG
            ? t.result.coachErrorTooLong
            : t.result.coachErrorUnsafe,
      });
      // Remove the refused question, including on a manual retry.
      setMessages(history.slice(0, -1));
      setInput((current) => current || question.content);
    };

    const body = prepareCoachRequest({ puzzleId, locale, userMove, personaId, history });
    if (body === null) return rejectQuestion(GUARD_REJECTION_CODES.MESSAGE_TOO_LONG);

    const controller = new AbortController();
    abortRef.current = controller;
    setPending(true);
    setStreamingContent("");
    setError(null);
    let fullContent = "";
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      const deviceId = getOrCreateDeviceId();
      headers[isGuest ? "x-go-daily-guest-device-id" : "x-go-daily-device-id"] = deviceId;
      const res = await fetch("/api/coach", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers,
        body,
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        void res.body?.cancel().catch(() => {});
        return;
      }

      if (!res.ok) {
        if (res.status === 413) return rejectQuestion(GUARD_REJECTION_CODES.MESSAGE_TOO_LONG);
        const data = (await res.json()) as { error?: string; code?: string };
        if (controller.signal.aborted) return;
        if (isGuardRejectionCode(data.code)) return rejectQuestion(data.code);
        if (isCoachErrorCode(data.code)) {
          track("coach_error_shown", {
            locale,
            source: promptSource,
            contentTier,
            result: data.code,
          });
          setError({ kind: data.code });
        } else {
          track("coach_error_shown", {
            locale,
            source: promptSource,
            contentTier,
            result: "generic",
          });
          setError({
            kind: "generic",
            message: data.error ?? `Request failed (${res.status})`,
          });
        }
        return;
      }

      // Read SSE stream
      const reader = res.body?.getReader();
      if (!reader) {
        track("coach_error_shown", {
          locale,
          source: promptSource,
          contentTier,
          result: "generic",
        });
        setError({ kind: "generic", message: t.result.coachErrorNoResponse });
        return;
      }
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let buffer = "";
      // At done the server may still be flushing analytics. Leave a successful
      // stream alone, but explicitly cancel a broken or superseded reader.
      let receivedDone = false;
      let streamError: string | undefined;
      const cancelReader = () => void reader.cancel().catch(() => {});
      controller.signal.addEventListener("abort", cancelReader, { once: true });

      const processLine = (line: string) => {
        if (!line.trim() || line.startsWith(":")) return;
        if (!line.startsWith("data:")) throw new Error("Invalid coach event");
        const evt = JSON.parse(line.slice(5)) as {
          delta?: string;
          done?: boolean;
          usage?: CoachUsageSnapshot;
          error?: string;
        };
        if (evt.error !== undefined) {
          const errors: Record<string, string> = {
            timeout: t.result.coachErrorTimeout,
            rate_limit: t.result.coachErrorRateLimit,
            auth_error: t.result.coachErrorAuth,
            empty_reply: t.result.coachErrorEmpty,
          };
          streamError = Object.hasOwn(errors, evt.error)
            ? errors[evt.error]
            : t.result.coachErrorTemporary;
          throw new Error("Coach stream error");
        }
        if (evt.done === true && evt.delta === undefined) {
          receivedDone = true;
          if (evt.usage) setQuotaState(getQuotaStateFromUsage(evt.usage));
          return;
        }
        if (typeof evt.delta !== "string" || evt.done !== undefined) {
          throw new Error("Invalid coach delta");
        }
        fullContent += evt.delta;
        setStreamingContent(fullContent);
      };

      try {
        while (!receivedDone) {
          const { done, value } = await reader.read();
          if (controller.signal.aborted) return;
          if (done) {
            // A proxy can strip the final newline, but never omit the terminal event.
            processLine(buffer + decoder.decode());
            if (!receivedDone) throw new Error("Incomplete coach stream");
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            processLine(line);
            if (receivedDone) break;
          }
        }
      } catch {
        if (controller.signal.aborted) return;
        controller.abort();
        track("coach_error_shown", {
          locale,
          source: promptSource,
          contentTier,
          result: "stream_error",
        });
        setError({
          kind: "generic",
          message: streamError ?? t.result.coachErrorNetwork,
          partial: fullContent.trim(),
        });
        return;
      } finally {
        controller.signal.removeEventListener("abort", cancelReader);
        reader.releaseLock();
      }

      if (!fullContent.trim()) {
        track("coach_error_shown", {
          locale,
          source: promptSource,
          contentTier,
          result: "empty_response",
        });
        setError({ kind: "generic", message: t.result.coachErrorEmpty });
        return;
      }

      const reply = fullContent.trim();
      const completed: CoachMessage[] = [
        ...history,
        { role: "assistant", content: reply, ts: timestampMs() },
      ];
      setMessages(completed);
      try {
        if (historyKey) window.sessionStorage.setItem(historyKey, JSON.stringify(completed));
      } catch {
        console.warn("[coach] failed to persist history");
      }
      track("coach_response_completed", {
        locale,
        source: promptSource,
        contentTier,
        result: "completed",
      });
    } catch {
      if (controller.signal.aborted) return;
      console.error("[coach] request failed");
      track("coach_error_shown", {
        locale,
        source: promptSource,
        contentTier,
        result: "generic",
      });
      setError({
        kind: "generic",
        message: t.result.coachErrorNetwork,
      });
      return;
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setPending(false);
        setStreamingContent("");
      }
    }
  }

  const sendText = async (text: string, promptKey = "freeform") => {
    const normalizedText = text.trim();
    if (!normalizedText || pending || !canUseCoach) return;
    const promptSource = promptKey === "freeform" ? "composer" : suggestedPromptSource;
    track("coach_prompt_clicked", {
      locale,
      source: promptSource,
      contentTier,
      promptKey,
    });
    // A failed question remains visible for manual retry only. Never send it
    // with a different question or persist it as a completed turn.
    const completed = messages.at(-1)?.role === "user" ? messages.slice(0, -1) : messages;
    const next: CoachMessage[] = [
      ...completed,
      { role: "user", content: normalizedText, ts: timestampMs() },
    ];
    setMessages(next);
    setInput("");
    await requestReply(next, promptSource);
  };

  const send = async () => {
    const text = input.trim();
    if (!text || pending || !canUseCoach) return;
    await sendText(text);
  };

  const sendSuggestedPrompt = async (prompt: string, index: number) => {
    const promptKey = `suggested_${index}`;
    await sendText(prompt, promptKey);
  };

  const retry = async () => {
    if (pending || !canUseCoach) return;
    setError(null);
    await requestReply(messages, "composer");
  };

  return (
    <>
      <div
        ref={scrollRef}
        className="max-h-[420px] overflow-y-auto px-4 py-4 flex flex-col gap-3"
        aria-live="polite"
        aria-atomic="false"
      >
        {switching && (
          <div className="flex flex-col gap-2 animate-pulse" aria-label="Switching mentor…">
            <div className="h-3 w-3/4 rounded bg-white/10" />
            <div className="h-3 w-1/2 rounded bg-white/10" />
          </div>
        )}
        {!switching && messages.length === 0 && !pending && !error && (
          <div className="space-y-3">
            <p className="text-sm text-white/50">
              {canUseCoach ? t.result.coachEmpty : restrictedText}
            </p>
            {suggestedQuestions.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {suggestedQuestions.map((prompt, index) =>
                  canUseCoach ? (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => {
                        void sendSuggestedPrompt(prompt, index);
                      }}
                      disabled={pending || switching}
                      className="rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-white/65 transition-colors hover:border-[color:var(--color-accent)]/40 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ) : (
                    <span
                      key={prompt}
                      className="rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-white/45"
                    >
                      {prompt}
                    </span>
                  ),
                )}
              </div>
            )}
          </div>
        )}
        {!switching &&
          messages.map((m, i) => (
            <div
              key={`${m.ts}-${i}`}
              className={
                "text-sm leading-relaxed whitespace-pre-wrap " +
                (m.role === "assistant"
                  ? "text-white/85"
                  : "self-end max-w-[85%] rounded-lg bg-[color:var(--color-accent)]/15 text-white px-3 py-2 border border-[color:var(--color-accent)]/20")
              }
            >
              {m.content}
            </div>
          ))}
        {!switching && pending && !streamingContent && (
          <div className="text-sm text-white/50 flex items-center gap-1.5">
            <span>{t.result.thinking}</span>
            <span className="inline-flex gap-0.5" aria-hidden="true">
              <span className="w-1 h-1 rounded-full bg-white/50 animate-[dotPulse_1.4s_ease-in-out_infinite]" />
              <span className="w-1 h-1 rounded-full bg-white/50 animate-[dotPulse_1.4s_ease-in-out_0.2s_infinite]" />
              <span className="w-1 h-1 rounded-full bg-white/50 animate-[dotPulse_1.4s_ease-in-out_0.4s_infinite]" />
            </span>
          </div>
        )}
        {!switching && pending && streamingContent && (
          <div className="text-sm leading-relaxed whitespace-pre-wrap text-white/85">
            {streamingContent}
          </div>
        )}
        {error?.kind === "blocked" && (
          <div
            className="flex items-start gap-2 text-sm text-[color:var(--color-warn)]"
            role="alert"
          >
            <span>{error.message}</span>
          </div>
        )}
        {error?.kind === "generic" && error.partial && (
          <p className="whitespace-pre-wrap wrap-anywhere text-sm text-white/85">{error.partial}</p>
        )}
        {error?.kind === "generic" && (
          <div
            className="flex items-center gap-2 text-sm text-[color:var(--color-warn)]"
            role="alert"
          >
            <span>
              {error.message}
              {error.partial && ` ${t.result.coachIncomplete}`}
            </span>
            <button
              type="button"
              onClick={retry}
              disabled={pending}
              className="ml-auto shrink-0 rounded-full border border-white/15 px-3 py-1 text-xs text-white/60 hover:text-white hover:border-white/30 disabled:opacity-40 transition-colors"
            >
              {t.result.coachRetry}
            </button>
          </div>
        )}
        {error && error.kind !== "generic" && error.kind !== "blocked" && (
          <CoachLimitCard kind={error.kind} pathname={pathname} isGuest={isGuest} />
        )}
      </div>

      <div className="border-t border-[color:var(--color-line)] p-3 flex items-center gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={t.result.coachPlaceholder}
          aria-label={t.result.coachPlaceholder}
          disabled={pending || switching || !canUseCoach}
          className="flex-1 rounded-full border border-[color:var(--color-line)] bg-white/5 text-white placeholder:text-white/35 px-4 py-2 text-sm focus:outline-none focus:border-[color:var(--color-accent)]"
        />
        <button
          type="button"
          onClick={send}
          disabled={pending || switching || !input.trim() || !canUseCoach}
          className="px-4 py-2 rounded-full bg-white/10 text-white text-sm font-medium disabled:opacity-40 hover:bg-[color:var(--color-accent)] hover:text-black transition-colors"
        >
          {t.result.send}
        </button>
      </div>
    </>
  );
}

function getCapabilityText(
  result: ReturnType<typeof useLocale>["t"]["result"],
  coachAccess?: PublicCoachAccess,
): string {
  if (!coachAccess) return result.coachReadyBoundary;
  if (coachAccess.contentTier === "variation-ready") return result.coachVariationReady;
  if (coachAccess.contentTier === "coach-ready") return result.coachReadyBoundary;
  if (coachAccess.contentTier === "coach-eligible") return result.coachTierEligible;
  return result.coachTierBasicExplained;
}

function getRestrictedText(
  result: ReturnType<typeof useLocale>["t"]["result"],
  coachAccess?: PublicCoachAccess,
): string {
  if (coachAccess?.contentTier === "coach-eligible") return result.coachEligibleLimited;
  if (coachAccess?.contentTier === "variation-ready") return result.coachVariationReady;
  return result.coachBasicExplained;
}

function getQuotaText(
  result: ReturnType<typeof useLocale>["t"]["result"],
  quotaState: CoachQuotaState,
  canUseCoach: boolean,
): string {
  if (!canUseCoach) return result.coachQuotaUnavailable;
  if (quotaState === "checking") return result.coachStatusLoading;
  if (quotaState === "available") return result.coachQuotaAvailable;
  if (quotaState === "near-limit") return result.coachQuotaNearLimit;
  if (quotaState === "unavailable") return result.coachQuotaUnavailable;
  return result.coachQuotaUnknown;
}

function getQuotaStateFromUsage(usage: CoachUsageSnapshot): CoachQuotaState {
  const remaining = Math.min(
    usage.dailyRemaining ?? Number.POSITIVE_INFINITY,
    usage.monthlyRemaining ?? Number.POSITIVE_INFINITY,
  );
  if (remaining <= 0) return "unavailable";
  if (remaining <= LOW_QUOTA_THRESHOLD) return "near-limit";
  if (Number.isFinite(remaining)) return "available";
  return "unknown";
}

function buildSuggestedQuestions({
  result,
  coachAccess,
  suggestedPrompts,
}: {
  result: ReturnType<typeof useLocale>["t"]["result"];
  coachAccess?: PublicCoachAccess;
  suggestedPrompts: string[];
}): string[] {
  const canUseCoach = coachAccess?.capabilities.fullCoach ?? true;
  const defaults = canUseCoach
    ? [
        result.coachPromptMainLine,
        result.coachPromptWhyWrong,
        result.coachPromptPattern,
        result.coachPromptNextJudgment,
      ]
    : coachAccess?.contentTier === "coach-eligible"
      ? [result.coachPromptBasicExplanation, result.coachPromptReviewNote]
      : [result.coachPromptBasicExplanation];

  const merged = canUseCoach ? [...suggestedPrompts, ...defaults] : defaults;
  return Array.from(new Set(merged.filter((prompt) => prompt.trim().length > 0))).slice(0, 4);
}

function CoachLimitCard({
  kind,
  pathname,
  isGuest,
}: {
  kind: CoachErrorCode;
  pathname: string | null;
  isGuest: boolean;
}) {
  const { t } = useLocale();

  if (kind === "coach_unavailable" || kind === "quota_write_failed") {
    return (
      <p role="alert" className="text-sm text-[color:var(--color-warn)]">
        {kind === "coach_unavailable" ? t.result.coachLimited : t.result.coachErrorTemporary}
      </p>
    );
  }

  const body =
    kind === "login_required"
      ? t.result.coachGuestLocked
      : kind === "device_limit"
        ? t.auth.session.deviceLimitBody
        : isGuest && kind === "daily_limit_reached"
          ? t.result.coachGuestDailyLimit
          : isGuest && kind === "monthly_limit_reached"
            ? t.result.coachGuestMonthlyLimit
            : kind === "daily_limit_reached"
              ? t.result.coachDailyLimitReached
              : t.result.coachMonthlyLimitReached;

  const showSignup = isGuest && kind !== "login_required";
  const isLogin = kind === "login_required";
  const cta = showSignup
    ? t.result.coachSignUpCta
    : isLogin
      ? t.result.coachSignInCta
      : kind === "device_limit"
        ? t.pricing.seePlans
        : t.result.coachUpgradeCta;
  const href =
    showSignup || isLogin
      ? `/login${pathname ? `?next=${encodeURIComponent(pathname)}` : ""}`
      : "/pricing";

  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-lg border border-white/10 bg-white/[0.03] p-4"
    >
      <p className="text-sm leading-relaxed text-white/80">{body}</p>
      <LocalizedLink
        href={href}
        className="self-start rounded-full bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-black transition-opacity hover:opacity-90"
      >
        {cta}
      </LocalizedLink>
    </div>
  );
}
