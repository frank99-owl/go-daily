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

let attemptsCache: { data: AttemptRecord[]; raw: string | null } | null = null;

// Never overwrite an unreadable history with an empty one. Keep new
// attempts in memory only until the next full page load.
let temporaryAttempts: AttemptRecord[] | null = null;

export function isAttemptStorageTemporary(): boolean {
  return temporaryAttempts !== null;
}

export function loadAttempts(): AttemptRecord[] {
  if (typeof window === "undefined") return [];
  if (temporaryAttempts !== null) return temporaryAttempts;

  try {
    // Another tab can save during a remote pull, import or reveal refresh.
    // Cache parsing and checksum work only while the underlying value matches.
    const raw = window.localStorage.getItem(ATTEMPTS_STORAGE_KEY);
    if (attemptsCache && attemptsCache.raw === raw) return attemptsCache.data;
    const data = raw ? readStoredAttempts(raw) : [];
    attemptsCache = { data, raw };
    return data;
  } catch (err) {
    if (!(err instanceof DOMException)) throw err;
    temporaryAttempts = attemptsCache?.data ?? [];
    return temporaryAttempts;
  }
}

function readStoredAttempts(raw: string): AttemptRecord[] {
  const protectedData = loadWithIntegrity<AttemptRecord>(ATTEMPTS_STORAGE_KEY, raw);
  if (protectedData !== null) return protectedData;

  // Fall back to plain data (migration path for existing users)
  const plain = migratePlainData(ATTEMPTS_STORAGE_KEY, isAttemptRecord);
  if (plain !== null) {
    // Migrate to new format
    saveWithIntegrity(ATTEMPTS_STORAGE_KEY, plain);
    return plain;
  }

  return [];
}

export function replaceAttempts(
  records: AttemptRecord[],
  { requirePersistence = false } = {},
): void {
  if (typeof window === "undefined") return;
  if (temporaryAttempts !== null || !saveWithIntegrity(ATTEMPTS_STORAGE_KEY, records)) {
    // Restoring a backup must not report success if a reload would lose it.
    if (requirePersistence) throw new Error("Persistent storage unavailable");
    temporaryAttempts = records;
  }
  attemptsCache = null;
}

/**
 * Append an attempt record. We intentionally keep every attempt (including
 * repeats for the same puzzleId) so we can show per-puzzle history,
 * AC rate, and an honest per-day heatmap count.
 */
export function saveAttempt(record: AttemptRecord): void {
  if (typeof window === "undefined") return;
  replaceAttempts([...loadAttempts(), record]);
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

// A streak survives until the end of today even if today's puzzle is still open.
export function computeStreak(attempts: AttemptRecord[]): number {
  const correctByDate = new Set(attempts.filter((a) => a.correct).map((a) => a.date));
  let streak = 0;
  const cursor = new Date();
  if (!correctByDate.has(todayLocalKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  while (correctByDate.delete(todayLocalKey(cursor))) {
    streak++;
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
