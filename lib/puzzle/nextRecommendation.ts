import { inferMistakeReason, type MistakeReasonId } from "@/lib/puzzle/mistakeReason";
import {
  getDifficultiesForOnboardingLevel,
  type OnboardingLevel,
  type PuzzleDifficulty,
} from "@/lib/puzzle/onboardingLevels";
import { indexAttempts } from "@/lib/puzzle/puzzleStatus";
import type { AttemptRecord, PuzzleSummary, PuzzleTag } from "@/types";

export type NextRecommendationPrimaryAction = "continue-practice" | "review-mistakes";
export type NextRecommendationDifficultyHint = "same-level" | "step-up" | "step-down";
export type NextRecommendationReasonId =
  | "onboarding-path"
  | "correct-same-level"
  | "correct-step-up"
  | "correct-step-down"
  | "wrong-same-mistake"
  | "wrong-same-topic"
  | "target-weak-area"
  | "review-backlog"
  | "fallback-practice";

export type NextRecommendationPuzzle = {
  id: string;
  difficulty: PuzzleDifficulty;
  tag: PuzzleTag;
};

export type NextRecommendationInput = {
  puzzle: NextRecommendationPuzzle;
  correct: boolean;
  mistakeReasonId?: MistakeReasonId | null;
  attempts: AttemptRecord[];
  onboardingLevel?: OnboardingLevel | null;
  summaries?: PuzzleSummary[];
};

export type NextRecommendation = {
  primaryAction: NextRecommendationPrimaryAction;
  targetLevel: OnboardingLevel;
  targetDifficulty: PuzzleDifficulty;
  difficultyHint: NextRecommendationDifficultyHint;
  targetTag?: PuzzleTag;
  mistakeReasonId?: MistakeReasonId;
  reasonId: NextRecommendationReasonId;
  includeReviewPrompt: boolean;
  reviewBacklogCount: number;
};

const REVIEW_BACKLOG_THRESHOLD = 5;
const RECENT_ATTEMPTS_WINDOW = 20;
const ADAPTIVE_DIFFICULTY_WINDOW = 10;
const STEP_UP_THRESHOLD = 0.8;
const STEP_DOWN_THRESHOLD = 0.4;

function levelForDifficulty(difficulty: PuzzleDifficulty): OnboardingLevel {
  if (difficulty <= 1) return "beginner";
  if (difficulty <= 3) return "intermediate";
  return "advanced";
}

function clampDifficulty(value: number): PuzzleDifficulty {
  return Math.min(5, Math.max(1, value)) as PuzzleDifficulty;
}

/** Keep the observed topic. A shape-reading error can be either tesuji or life and death. */
export function analyzeWeakAreas(attempts: AttemptRecord[], summaries: PuzzleSummary[]) {
  const byId = new Map(summaries.map((summary) => [summary.id, summary]));
  const recent = [...attempts]
    .sort((a, b) => b.solvedAtMs - a.solvedAtMs)
    .slice(0, RECENT_ATTEMPTS_WINDOW);
  const topics = new Map<PuzzleTag, { tag: PuzzleTag; count: number; reason: MistakeReasonId }>();
  for (const { latest } of indexAttempts(recent).values()) {
    const summary = byId.get(latest.puzzleId);
    if (latest.correct || !summary) continue;
    const topic = topics.get(summary.tag);
    if (topic) topic.count++;
    else
      topics.set(summary.tag, { tag: summary.tag, count: 1, reason: inferMistakeReason(summary) });
  }
  return Array.from(topics.values()).sort((a, b) => b.count - a.count);
}

/**
 * Compute adaptive difficulty based on recent accuracy.
 * Returns a difficulty adjustment: +1 (step up), 0 (same), or -1 (step down).
 */
export function computeAdaptiveDifficulty(attempts: AttemptRecord[]): -1 | 0 | 1 {
  if (attempts.length < ADAPTIVE_DIFFICULTY_WINDOW) return 0;

  const sorted = [...attempts].sort((a, b) => b.solvedAtMs - a.solvedAtMs);
  const recent = sorted.slice(0, ADAPTIVE_DIFFICULTY_WINDOW);
  const correctCount = recent.filter((a) => a.correct).length;
  const accuracy = correctCount / recent.length;

  if (accuracy >= STEP_UP_THRESHOLD) return 1;
  if (accuracy <= STEP_DOWN_THRESHOLD) return -1;
  return 0;
}

export function getNextRecommendation(input: NextRecommendationInput): NextRecommendation {
  // When the optional index failed to load we can still use local history.
  const known = input.summaries?.length ? new Set(input.summaries.map((s) => s.id)) : null;
  const progress = indexAttempts(input.attempts);
  const reviewBacklogCount = Array.from(progress.values()).filter(
    ({ latest }) => !latest.correct && (!known || known.has(latest.puzzleId)),
  ).length;
  const includeReviewPrompt = reviewBacklogCount > 0;
  const currentLevel = levelForDifficulty(input.puzzle.difficulty);

  // Onboarding: stay on the selected level.
  if (input.onboardingLevel) {
    return {
      primaryAction: "continue-practice",
      targetLevel: input.onboardingLevel,
      targetDifficulty: input.puzzle.difficulty,
      difficultyHint: "same-level",
      reasonId: "onboarding-path",
      includeReviewPrompt,
      reviewBacklogCount,
    };
  }

  // No attempts yet: fall back to current level.
  if (input.attempts.length === 0) {
    return {
      primaryAction: "continue-practice",
      targetLevel: currentLevel,
      targetDifficulty: input.puzzle.difficulty,
      difficultyHint: "same-level",
      reasonId: "fallback-practice",
      includeReviewPrompt,
      reviewBacklogCount,
    };
  }

  // Large review backlog: prioritize review over new practice.
  if (reviewBacklogCount >= REVIEW_BACKLOG_THRESHOLD && input.correct) {
    return {
      primaryAction: "review-mistakes",
      targetLevel: currentLevel,
      targetDifficulty: input.puzzle.difficulty,
      difficultyHint: "same-level",
      reasonId: "review-backlog",
      includeReviewPrompt: true,
      reviewBacklogCount,
    };
  }

  // Wrong answer: target the same topic/mistake reason.
  if (!input.correct) {
    return {
      primaryAction: "continue-practice",
      targetLevel: currentLevel,
      targetDifficulty: input.puzzle.difficulty,
      difficultyHint: "same-level",
      targetTag: input.puzzle.tag,
      ...(input.mistakeReasonId ? { mistakeReasonId: input.mistakeReasonId } : {}),
      reasonId: input.mistakeReasonId ? "wrong-same-mistake" : "wrong-same-topic",
      includeReviewPrompt,
      reviewBacklogCount,
    };
  }

  // Correct answer: check for weak-area targeting first.
  const allowed = getDifficultiesForOnboardingLevel(currentLevel);
  const weak = analyzeWeakAreas(input.attempts, input.summaries ?? []).find(
    ({ tag }) =>
      tag !== input.puzzle.tag &&
      input.summaries?.some((s) => s.tag === tag && allowed.includes(s.difficulty)),
  );
  if (weak) {
    return {
      primaryAction: "continue-practice",
      targetLevel: currentLevel,
      targetDifficulty: input.puzzle.difficulty,
      difficultyHint: "same-level",
      targetTag: weak.tag,
      mistakeReasonId: weak.reason,
      reasonId: "target-weak-area",
      includeReviewPrompt,
      reviewBacklogCount,
    };
  }

  // A clean solve is a provisional signal only until a full window is available.
  const delta =
    input.attempts.length >= ADAPTIVE_DIFFICULTY_WINDOW
      ? computeAdaptiveDifficulty(input.attempts)
      : progress.get(input.puzzle.id)?.missed
        ? 0
        : 1;
  const targetDifficulty = clampDifficulty(input.puzzle.difficulty + delta);
  const difficultyHint =
    targetDifficulty === input.puzzle.difficulty
      ? "same-level"
      : delta > 0
        ? "step-up"
        : "step-down";
  return {
    primaryAction: "continue-practice",
    targetLevel: levelForDifficulty(targetDifficulty),
    targetDifficulty,
    difficultyHint,
    reasonId: `correct-${difficultyHint}`,
    includeReviewPrompt,
    reviewBacklogCount,
  };
}
