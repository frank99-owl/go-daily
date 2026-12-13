import { todayLocalKey } from "@/lib/dateUtils";
import type { AttemptRecord, Coord } from "@/types";

import { loadWithIntegrity, migratePlainData, saveWithIntegrity } from "./storageIntegrity";

export const ATTEMPTS_STORAGE_KEY = "go-daily.attempts";

type CreateAttemptRecordInput = {
  puzzleId: string;
  userMove: Coord | null;
  correct: boolean;
  date?: string;
  solvedAtMs?: number;
  revealToken?: string;
};

let _attemptsCache: { data: AttemptRecord[]; ts: number } | null = null;
const ATTEMPTS_CACHE_TTL_MS = 1000;

export function loadAttempts(): AttemptRecord[] {
  if (typeof window === "undefined") return [];

  const now = Date.now();
  if (_attemptsCache && now - _attemptsCache.ts < ATTEMPTS_CACHE_TTL_MS) {
    return _attemptsCache.data;
  }

  // Try integrity-protected load first
  const protectedData = loadWithIntegrity<AttemptRecord>(ATTEMPTS_STORAGE_KEY);
  if (protectedData !== null) {
    _attemptsCache = { data: protectedData, ts: now };
    return protectedData;
  }

  // Fall back to plain data (migration path for existing users)
  const plain = migratePlainData(ATTEMPTS_STORAGE_KEY, isAttemptRecord);
  if (plain !== null) {
    // Migrate to new format
    saveWithIntegrity(ATTEMPTS_STORAGE_KEY, plain);
    _attemptsCache = { data: plain, ts: now };
    return plain;
  }

  _attemptsCache = { data: [], ts: now };
  return [];
}

export function replaceAttempts(records: AttemptRecord[]): void {
  if (typeof window === "undefined") return;
  _attemptsCache = null;
  saveWithIntegrity(ATTEMPTS_STORAGE_KEY, records);
}

/**
 * Append an attempt record. We intentionally keep every attempt (including
 * repeats for the same puzzleId) so we can show per-puzzle history,
 * AC rate, and an honest per-day heatmap count.
 */
export function saveAttempt(record: AttemptRecord): void {
  if (typeof window === "undefined") return;
  // Invalidate cache before reading so we get fresh data
  _attemptsCache = null;
  const all = loadAttempts();
  all.push(record);
  replaceAttempts(all);
}

export function createAttemptRecord({
  puzzleId,
  userMove,
  correct,
  date = todayLocalKey(),
  solvedAtMs = Date.now(),
  revealToken,
}: CreateAttemptRecordInput): AttemptRecord {
  return {
    puzzleId,
    date,
    userMove,
    correct,
    solvedAtMs,
    ...(revealToken ? { revealToken } : {}),
  };
}

/** Latest attempt for a puzzle (most recent `solvedAtMs`), or null if none. */
export function getAttemptFor(puzzleId: string): AttemptRecord | null {
  const list = loadAttempts().filter((a) => a.puzzleId === puzzleId);
  if (list.length === 0) return null;
  return list.reduce((latest, a) => (a.solvedAtMs > latest.solvedAtMs ? a : latest));
}

/** Full attempt history for a puzzle, newest first. */
export function getAttemptsFor(puzzleId: string): AttemptRecord[] {
  return loadAttempts()
    .filter((a) => a.puzzleId === puzzleId)
    .sort((a, b) => b.solvedAtMs - a.solvedAtMs);
}

// Current streak: consecutive days up to today (inclusive) with at least one
// correct attempt. Breaks on any gap.
export function computeStreak(attempts: AttemptRecord[]): number {
  const correctByDate = new Set(attempts.filter((a) => a.correct).map((a) => a.date));
  let streak = 0;
  const cursor = new Date();
  // Allow today to be empty without breaking the streak — only count if yesterday and earlier line up.
  // But a simple rule: start counting from today; stop when we hit a missing day.
  for (let i = 0; i < 365; i++) {
    const key = todayLocalKey(cursor);
    if (correctByDate.has(key)) {
      streak++;
    } else if (i === 0) {
      // Today not yet solved — check from yesterday.
      cursor.setDate(cursor.getDate() - 1);
      continue;
    } else {
      break;
    }
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export function computeAccuracy(attempts: AttemptRecord[]): number {
  if (attempts.length === 0) return 0;
  const correct = attempts.filter((a) => a.correct).length;
  return Math.round((correct / attempts.length) * 100);
}

function isCoord(value: unknown): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as Record<string, unknown>).x === "number" &&
    Number.isInteger((value as Record<string, unknown>).x) &&
    typeof (value as Record<string, unknown>).y === "number" &&
    Number.isInteger((value as Record<string, unknown>).y)
  );
}

export function isAttemptRecord(value: unknown): value is AttemptRecord {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as Record<string, unknown>).puzzleId === "string" &&
    typeof (value as Record<string, unknown>).date === "string" &&
    ((value as Record<string, unknown>).userMove === null ||
      isCoord((value as Record<string, unknown>).userMove)) &&
    typeof (value as Record<string, unknown>).correct === "boolean" &&
    typeof (value as Record<string, unknown>).solvedAtMs === "number"
  );
}
