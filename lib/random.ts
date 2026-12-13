import { indexAttempts } from "@/lib/puzzle/puzzleStatus";
import type { AttemptRecord } from "@/types";

export type RandomPool = "all" | "unattempted" | "wrong";

/**
 * Pick a random puzzle from the pool, filtered by the user's attempt state.
 * Returns `null` only when the filter produces an empty pool (e.g. "wrong"
 * when the user has no mistakes yet) — the caller decides what to do (toast,
 * fallback, etc.).
 */
export function pickRandomPuzzle<T extends { id: string }>(
  puzzles: T[],
  attempts: AttemptRecord[],
  pool: RandomPool = "all",
): T | null {
  let candidates = puzzles;
  if (pool !== "all") {
    const progress = indexAttempts(attempts);
    candidates = puzzles.filter((p) =>
      pool === "wrong" ? progress.get(p.id)?.latest.correct === false : !progress.has(p.id),
    );
  }
  if (candidates.length === 0) return null;
  const idx = Math.floor(Math.random() * candidates.length);
  return candidates[idx];
}

export function pickRandomPuzzlePreferUnattempted<T extends { id: string }>(
  puzzles: T[],
  attemptedPuzzleIds: string[],
): T | null {
  if (puzzles.length === 0) return null;

  const attempted = new Set(attemptedPuzzleIds);
  const unattempted = puzzles.filter((puzzle) => !attempted.has(puzzle.id));
  const candidates = unattempted.length > 0 ? unattempted : puzzles;
  const idx = Math.floor(Math.random() * candidates.length);
  return candidates[idx];
}
