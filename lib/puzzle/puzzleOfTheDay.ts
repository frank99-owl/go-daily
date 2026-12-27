import { todayLocalKey } from "@/lib/dateUtils";
import type { Puzzle } from "@/types";

import { getDifficultiesForOnboardingLevel, type OnboardingLevel } from "./onboardingLevels";

// Anchor date for the rotation: day 0 of the cycle. Today (2026-04-18) is the
// first day the app ships with a non-empty library, so it maps to index 0.
// Puzzles rotate one-per-day, wrapping with modulo once we exhaust the corpus.
const ROTATION_ANCHOR = "2026-04-18";
const DAY_MS = 86_400_000;
type Entry = Pick<Puzzle, "id" | "difficulty">;
// Three bounded pools, never keyed by viewer or date. A fallback to the
// full corpus changes the input array and must not reuse the previous pools.
const levelPools = new WeakMap<readonly Entry[], Map<OnboardingLevel, Entry[]>>();

function selectPool(entries: readonly Entry[], level?: OnboardingLevel): readonly Entry[] {
  if (!level) return entries;
  let pools = levelPools.get(entries);
  if (!pools) {
    pools = new Map();
    levelPools.set(entries, pools);
  }
  let pool = pools.get(level);
  if (!pool) {
    const difficulties = getDifficultiesForOnboardingLevel(level);
    pool = entries.filter((puzzle) => difficulties.includes(puzzle.difficulty));
    pools.set(level, pool);
  }
  return pool;
}

function parseYmdUTC(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function stableHash(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Return the puzzle scheduled for the given local YYYY-MM-DD.
 */
export async function getPuzzleForDate(
  date: string,
  options: { level?: OnboardingLevel; viewerKey?: string } = {},
): Promise<Puzzle> {
  const { getPuzzleById, getRotationEntries } = await import("@/content/puzzles.server");
  const entries = getRotationEntries();

  if (entries.length === 0) {
    throw new Error("No puzzles available — did importTsumego.ts run?");
  }

  const pool = selectPool(entries, options.level);

  if (pool.length === 0) {
    throw new Error(`No puzzles available for daily level "${options.level}".`);
  }

  const diffDays = Math.floor((parseYmdUTC(date) - parseYmdUTC(ROTATION_ANCHOR)) / DAY_MS);
  const viewerOffset =
    options.level || options.viewerKey
      ? stableHash(`${options.level ?? "all"}:${options.viewerKey ?? "global"}`)
      : 0;
  const idx = (((diffDays + viewerOffset) % pool.length) + pool.length) % pool.length;
  const puzzle = getPuzzleById(pool[idx].id);
  if (!puzzle) throw new Error("Missing daily puzzle");
  return puzzle;
}

export { todayLocalKey };
