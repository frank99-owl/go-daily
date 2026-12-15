"use client";

import { motion } from "framer-motion";
import { BookOpenCheck, ChevronDown, Cloud, MessageCircleQuestion } from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { LocalizedLink } from "@/components/LocalizedLink";
import { PuzzleBoard } from "@/components/PuzzleBoard";
import { getAllSummaries } from "@/content/puzzleSummaries";
import { useCurrentUser } from "@/lib/auth/auth";
import { useLocale } from "@/lib/i18n/i18n";
import { localePath } from "@/lib/i18n/localePath";
import { localized } from "@/lib/i18n/localized";
import { track } from "@/lib/posthog/events";
import type { RecommendationType } from "@/lib/posthog/eventTypes";
import { getResultUnderstanding } from "@/lib/puzzle/mistakeReason";
import { getNextRecommendation } from "@/lib/puzzle/nextRecommendation";
import type { OnboardingLevel } from "@/lib/puzzle/onboardingLevels";
import { loadAttempts } from "@/lib/storage/storage";
import type { PublicCoachAccess, PublicPuzzle, PuzzleSummary } from "@/types";

import { ResultBoard } from "./ResultBoard";
import { usePuzzleResult } from "./usePuzzleResult";

const CoachDialogue = dynamic(
  () => import("@/components/CoachDialogue").then((m) => m.CoachDialogue),
  {
    loading: () => <div className="h-48 animate-pulse rounded-lg bg-ink/5" />,
  },
);
const ShareCard = dynamic(() => import("@/components/ShareCard").then((m) => m.ShareCard), {
  loading: () => <div className="h-64 animate-pulse rounded-lg bg-ink/5" />,
});

export type ResultSource = "result" | "onboarding";

type RandomPuzzleResponse = {
  puzzleId?: string;
  error?: string;
};

function fallbackCoachAccess(coachAvailable: boolean): PublicCoachAccess {
  return {
    available: coachAvailable,
    reason: coachAvailable ? "approved" : "restricted",
    contentTier: coachAvailable ? "coach-ready" : "basic-explained",
    qualityTier: coachAvailable ? "coach-ready" : "explained",
    hasVariationSupport: coachAvailable,
    capabilities: {
      staticExplanation: true,
      basicCoach: coachAvailable,
      fullCoach: coachAvailable,
      variationQuestions: false,
    },
  };
}

export function ResultClient({
  initialPuzzle,
  source = "result",
  onboardingLevel,
}: {
  initialPuzzle: PublicPuzzle;
  source?: ResultSource;
  onboardingLevel?: OnboardingLevel;
}) {
  const router = useRouter();
  const puzzle = initialPuzzle;
  const { t, locale } = useLocale();
  const coachAccess = puzzle.coachAccess ?? fallbackCoachAccess(puzzle.coachAvailable);
  const { user, loading: userLoading } = useCurrentUser();
  const resultAnalyticsSource = source === "onboarding" ? "onboarding_result" : "result";
  // The personalized daily pick can change by level, device and date.
  // A retry must always open this exact position.
  const retryPath = `/puzzles/${encodeURIComponent(puzzle.id)}`;
  const resultPath =
    source === "onboarding"
      ? `/result?id=${encodeURIComponent(puzzle.id)}&source=onboarding${
          onboardingLevel ? `&level=${onboardingLevel}` : ""
        }`
      : `/result?id=${encodeURIComponent(puzzle.id)}`;
  const loginHref = `/login?next=${encodeURIComponent(localePath(locale, resultPath))}`;
  const { state, reload } = usePuzzleResult(puzzle.id);
  const { attempt, history, allAttempts, reveal } = state ?? {
    attempt: null,
    history: [],
    allAttempts: [],
    reveal: null,
  };
  const [summaries, setSummaries] = useState<PuzzleSummary[] | null>(null);
  const [nextPuzzlePending, setNextPuzzlePending] = useState(false);
  const [coachPanel, setCoachPanel] = useState<"idle" | "open" | "closed">("idle");
  const [nextPuzzleError, setNextPuzzleError] = useState<string | null>(null);
  const signupPromptTrackedRef = useRef(false);
  const resultViewedTrackedRef = useRef(false);

  // The current puzzle already supplies its topic and difficulty. Only a
  // miss on another puzzle needs the index for topic and backlog lookup.
  const needsSummaries =
    !!attempt &&
    state?.status !== "missing" &&
    allAttempts.some((item) => !item.correct && item.puzzleId !== puzzle.id);
  const waitingForSummaries = needsSummaries && summaries === null;

  useEffect(() => {
    if (!waitingForSummaries) return;
    let cancelled = false;
    void getAllSummaries()
      .then((items) => {
        if (!cancelled) setSummaries(items);
      })
      .catch((err) => {
        console.warn("[result] failed to load recommendation summaries", err);
        if (!cancelled) setSummaries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [waitingForSummaries]);

  useEffect(() => {
    if (
      !attempt ||
      state?.status === "missing" ||
      state?.temporary ||
      userLoading ||
      user ||
      signupPromptTrackedRef.current
    )
      return;
    signupPromptTrackedRef.current = true;
    track("result_signup_prompt_view", { locale, source: resultAnalyticsSource });
  }, [attempt, state?.status, state?.temporary, locale, resultAnalyticsSource, user, userLoading]);

  const correct = attempt?.correct ?? false;
  const contentTier = coachAccess.contentTier;
  const resultUnderstanding = reveal
    ? getResultUnderstanding({
        tag: puzzle.tag,
        difficulty: puzzle.difficulty,
        boardSize: puzzle.boardSize,
        stones: puzzle.stones,
        correctMoves: reveal.correct,
        userMove: attempt?.userMove ?? null,
        correct,
      })
    : null;
  const understandingCopy = resultUnderstanding
    ? t.result.understanding.reasons[resultUnderstanding.id]
    : null;
  const mistakeReasonId = resultUnderstanding?.id ?? null;
  const nextRecommendation = useMemo(
    () =>
      getNextRecommendation({
        puzzle,
        correct,
        mistakeReasonId,
        attempts: allAttempts.length > 0 ? allAttempts : attempt ? [attempt] : [],
        summaries: summaries ?? undefined,
        onboardingLevel: source === "onboarding" ? (onboardingLevel ?? null) : null,
      }),
    [puzzle, correct, mistakeReasonId, allAttempts, attempt, summaries, source, onboardingLevel],
  );
  const recommendationCopy = t.result.nextRecommendation.reasons[nextRecommendation.reasonId];
  const nextPracticeLabel =
    nextPuzzlePending || waitingForSummaries
      ? t.result.nextRecommendation.cta.loading
      : nextRecommendation.difficultyHint === "step-up"
        ? t.result.nextRecommendation.cta.stepUp
        : nextRecommendation.difficultyHint === "step-down"
          ? t.result.nextRecommendation.cta.stepDown
          : nextRecommendation.targetTag
            ? nextRecommendation.targetTag === puzzle.tag
              ? t.result.nextRecommendation.cta.sameTopic
              : t.result.nextRecommendation.cta.topic.replace(
                  "{{tag}}",
                  t.tags[nextRecommendation.targetTag],
                )
            : t.result.nextRecommendation.cta.sameLevel;
  const coachPrompts = [
    t.result.coachPromptMainLine,
    t.result.coachPromptWhyWrong,
    t.result.coachPromptPattern,
    t.result.coachPromptNextJudgment,
  ];

  // History tally across ALL attempts on this puzzle (not just today). Shows
  // the "Attempt N · X correct, Y wrong" banner — LeetCode-style submission count.
  const totalAttempts = history.length;
  const correctCount = history.filter((a) => a.correct).length;
  const wrongCount = totalAttempts - correctCount;
  const nextRecommendationType: RecommendationType = nextRecommendation.targetTag
    ? nextRecommendation.targetTag === puzzle.tag
      ? "same-topic"
      : "weak-topic"
    : nextRecommendation.difficultyHint;

  useEffect(() => {
    if (!attempt || state?.status === "missing" || resultViewedTrackedRef.current) return;
    resultViewedTrackedRef.current = true;
    track("result_viewed", {
      locale,
      source: resultAnalyticsSource,
      result: attempt.correct ? "correct" : "wrong",
      tag: puzzle.tag,
      difficulty: puzzle.difficulty,
      contentTier,
    });
  }, [
    attempt,
    state?.status,
    contentTier,
    locale,
    puzzle.difficulty,
    puzzle.tag,
    resultAnalyticsSource,
  ]);

  const continueRecommendedPractice = async () => {
    if (nextPuzzlePending || waitingForSummaries) return;
    setNextPuzzlePending(true);
    setNextPuzzleError(null);

    try {
      const attemptedPuzzleIds = Array.from(
        new Set([...loadAttempts().map((item) => item.puzzleId), puzzle.id]),
      );
      const requestBody = {
        attemptedPuzzleIds,
        level: nextRecommendation.targetLevel,
        difficulty: nextRecommendation.targetDifficulty,
        ...(nextRecommendation.targetTag ? { tag: nextRecommendation.targetTag } : {}),
      };
      track("next_recommendation_clicked", {
        locale,
        source: resultAnalyticsSource,
        recommendationType: nextRecommendationType,
        level: nextRecommendation.targetLevel,
        ...(nextRecommendation.targetTag ? { tag: nextRecommendation.targetTag } : {}),
      });
      const response = await fetch("/api/puzzle/random", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(requestBody),
      });
      const data = (await response.json()) as RandomPuzzleResponse;
      if (!response.ok) {
        throw new Error(data.error ?? `Request failed (${response.status})`);
      }
      if (!data.puzzleId) {
        throw new Error("Invalid random puzzle response.");
      }
      router.push(localePath(locale, `/puzzles/${encodeURIComponent(data.puzzleId)}`));
    } catch (err) {
      console.warn("[result] failed to continue recommended practice", err);
      setNextPuzzleError(t.board.nextError);
    } finally {
      setNextPuzzlePending(false);
    }
  };

  if (!state)
    return (
      <p role="status" className="text-center text-sm text-white/60">
        {t.result.explanationLoading}
      </p>
    );
  if (!attempt || state.status === "missing") {
    return (
      <div className="mx-auto flex max-w-[520px] flex-col items-center gap-5">
        <h1 className="font-[family-name:var(--font-display)] text-2xl">
          {localized(puzzle.prompt, locale)}
        </h1>
        <PuzzleBoard
          puzzle={puzzle}
          stones={puzzle.stones}
          toPlay={puzzle.toPlay}
          disabled
          status={t.board.noAttempt}
        />
        <LocalizedLink
          href={retryPath}
          className="inline-flex min-h-11 items-center rounded-full bg-white/10 px-5 text-sm font-medium text-white hover:bg-[var(--color-accent)] hover:text-black"
        >
          {t.board.openPuzzle}
        </LocalizedLink>
        <ShareCard puzzle={puzzle} correct={null} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut" }}
        className={
          "rounded-xl px-5 py-4 border " +
          (correct
            ? "bg-[color:var(--color-success)]/10 border-[color:var(--color-success)]/30 text-[color:var(--color-success)]"
            : "bg-[color:var(--color-warn)]/10 border-[color:var(--color-warn)]/30 text-[color:var(--color-warn)]")
        }
      >
        <div className="text-sm font-medium">{correct ? t.result.correct : t.result.wrong}</div>
        <div className="text-sm mt-1 opacity-70">{localized(puzzle.prompt, locale)}</div>
        {totalAttempts > 0 && (
          <div className="text-sm mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 opacity-70">
            <span>{t.result.attemptCount.replace("{{count}}", String(totalAttempts))}</span>
            <span className="opacity-30">·</span>
            <span>
              {t.result.historyTally
                .replace("{{correct}}", String(correctCount))
                .replace("{{wrong}}", String(wrongCount))}
            </span>
          </div>
        )}
        {state.temporary && (
          <p role="status" className="mt-2 text-sm text-ink">
            {t.result.temporary}
          </p>
        )}
      </motion.div>

      {source === "onboarding" && (
        <section className="rounded-xl border border-[color:var(--color-accent)]/20 bg-[color:var(--color-accent)]/[0.06] p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.2em] text-[color:var(--color-accent)]">
                <BookOpenCheck className="h-3.5 w-3.5" />
                {t.onboarding.resultEyebrow}
              </div>
              <h2 className="font-[family-name:var(--font-display)] text-2xl text-white">
                {correct ? t.onboarding.resultTitleCorrect : t.onboarding.resultTitleWrong}
              </h2>
              <p className="max-w-2xl text-sm leading-relaxed text-white/60">
                {correct ? t.onboarding.resultBodyCorrect : t.onboarding.resultBodyWrong}
              </p>
            </div>
            <div className="grid min-w-[12rem] gap-2 text-xs text-white/55">
              <span>{t.onboarding.resultStepSubmitted}</span>
              <span>{t.onboarding.resultStepExplanation}</span>
              <span>{t.onboarding.resultStepReview}</span>
            </div>
          </div>
        </section>
      )}

      <ResultBoard
        key={attempt.solvedAtMs}
        puzzle={puzzle}
        attempt={attempt}
        reveal={reveal}
        source={resultAnalyticsSource}
        retryPath={retryPath}
        reload={reload}
        error={
          state.status === "limited"
            ? t.board.rateLimited
            : state.status === "error"
              ? t.board.revealError
              : null
        }
      />

      {resultUnderstanding && understandingCopy && (
        <section className="rounded-xl border border-white/10 bg-white/[0.04] p-5">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-[0.2em] text-[color:var(--color-accent)]/75">
              <BookOpenCheck className="h-3.5 w-3.5" />
              {resultUnderstanding.mode === "mistake"
                ? t.result.understanding.mistakeEyebrow
                : t.result.understanding.trainingEyebrow}
            </div>
            <span className="rounded-full border border-white/10 bg-black/20 px-2 py-0.5 text-[11px] text-white/45">
              {t.result.understanding.confidence[resultUnderstanding.confidence]}
            </span>
          </div>
          <div className="space-y-2">
            <h2 className="text-sm font-medium text-white">{understandingCopy.title}</h2>
            <p className="text-sm leading-relaxed text-white/60">
              {resultUnderstanding.mode === "mistake"
                ? understandingCopy.mistake
                : understandingCopy.training}
            </p>
          </div>
        </section>
      )}

      <section className="rounded-xl border border-[color:var(--color-accent)]/20 bg-[color:var(--color-accent)]/[0.05] p-5">
        <div className="mb-3 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.2em] text-[color:var(--color-accent)]/75">
          <BookOpenCheck className="h-3.5 w-3.5" />
          {t.result.nextRecommendation.eyebrow}
        </div>
        <div className="space-y-2">
          <h2 className="text-sm font-medium text-white">{recommendationCopy.title}</h2>
          <p className="text-sm leading-relaxed text-white/60">{recommendationCopy.body}</p>
          {nextRecommendation.includeReviewPrompt && (
            <p className="text-sm leading-relaxed text-white/50">
              {t.result.nextRecommendation.reviewPrompt.replace(
                "{{count}}",
                String(nextRecommendation.reviewBacklogCount),
              )}
            </p>
          )}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {nextRecommendation.primaryAction === "review-mistakes" ? (
            <LocalizedLink
              href="/review"
              onClick={() =>
                track("next_recommendation_clicked", {
                  locale,
                  source: resultAnalyticsSource,
                  recommendationType: "review",
                })
              }
              className="rounded-full bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-black transition-opacity hover:opacity-90"
            >
              {t.result.nextRecommendation.reviewCta}
            </LocalizedLink>
          ) : (
            <button
              type="button"
              onClick={() => {
                void continueRecommendedPractice();
              }}
              disabled={nextPuzzlePending || waitingForSummaries}
              className="rounded-full bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-black transition-opacity hover:opacity-90 disabled:cursor-wait disabled:opacity-50"
            >
              {nextPracticeLabel}
            </button>
          )}
          {nextRecommendation.primaryAction !== "review-mistakes" &&
            (nextRecommendation.includeReviewPrompt || !correct) && (
              <LocalizedLink
                href="/review"
                className="rounded-full border border-white/10 px-4 py-2 text-sm font-medium text-white/65 transition-colors hover:border-white/25 hover:text-white"
              >
                {t.result.nextRecommendation.reviewCta}
              </LocalizedLink>
            )}
          {nextPuzzleError && (
            <span className="text-sm text-[color:var(--color-warn)]" role="alert">
              {nextPuzzleError}
            </span>
          )}
        </div>
      </section>

      <div className="flex items-center justify-center gap-3 flex-wrap">
        <LocalizedLink
          href={source === "onboarding" ? "/review" : "/"}
          className="px-5 py-2 rounded-full bg-white/10 text-white text-sm font-medium hover:bg-[var(--color-accent)] hover:text-black transition-colors"
        >
          {source === "onboarding" ? t.result.openReview : t.result.backToHome}
        </LocalizedLink>
      </div>

      {!state.temporary && (
        <section className="rounded-xl border border-white/10 bg-white/[0.04] p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/10 bg-black/20 text-[color:var(--color-accent)]">
                <Cloud className="h-4 w-4" />
              </span>
              <div className="space-y-1">
                <h2 className="text-sm font-medium text-white">{t.result.saveTitle}</h2>
                <p className="text-sm leading-relaxed text-white/55">
                  {user ? t.result.saveBodySignedIn : t.result.saveBodyGuest}
                </p>
              </div>
            </div>
            <LocalizedLink
              href={user ? "/review" : loginHref}
              onClick={() =>
                track("review_saved_prompt_clicked", {
                  locale,
                  source: resultAnalyticsSource,
                })
              }
              className="self-start rounded-full bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-black transition-opacity hover:opacity-90 sm:self-center"
            >
              {user ? t.result.openReview : t.result.saveCtaGuest}
            </LocalizedLink>
          </div>
        </section>
      )}

      <div className="flex items-center justify-center">
        <ShareCard puzzle={puzzle} correct={correct} />
      </div>

      {attempt.userMove && coachAccess.capabilities.fullCoach && (
        <section>
          <button
            type="button"
            aria-expanded={coachPanel === "open"}
            aria-controls="result-coach"
            onClick={() => setCoachPanel((current) => (current === "open" ? "closed" : "open"))}
            className="flex min-h-11 items-center gap-2 text-sm font-medium text-white/75 hover:text-white"
          >
            <MessageCircleQuestion aria-hidden className="h-4 w-4 text-white/60" />
            {t.result.coachPromptTitle}
            <ChevronDown
              aria-hidden
              className={`h-4 w-4 ${coachPanel === "open" ? "rotate-180" : ""}`}
            />
          </button>
          {/* Preserve the draft and stream across collapses. Don't start quota
              checks or count coach_opened until the reader asks for coaching. */}
          <div id="result-coach" hidden={coachPanel !== "open"}>
            {coachPanel !== "idle" && (
              <CoachDialogue
                puzzleId={puzzle.id}
                userMove={attempt.userMove}
                coachAccess={coachAccess}
                suggestedPrompts={coachPrompts}
                suggestedPromptSource={resultAnalyticsSource}
              />
            )}
          </div>
        </section>
      )}
    </div>
  );
}
