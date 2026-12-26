/**
 * syncStorage — unified attempt persistence with three runtime states:
 *
 *   anon              localStorage only
 *   logged-in-online  localStorage (immediate) + IndexedDB queue → Supabase
 *   logged-in-offline localStorage (immediate) + IndexedDB queue (retries later)
 *
 * The queue lives in IndexedDB to survive page reloads, cross-tab navigation,
 * and offline-to-online transitions. ClientInit calls `flushSyncQueue` when
 * the browser comes back online for a logged-in user.
 */
import { get, update } from "idb-keyval";

import { createClient } from "@/lib/supabase/client";
import type { AttemptRecord } from "@/types";

import { attemptKey } from "./attemptKey";
import {
  loadAttempts as loadLocalAttempts,
  replaceAttempts as replaceLocalAttempts,
  saveAttempt as saveLocalAttempt,
} from "./storage";

export interface SyncStorage {
  getAttempts(): Promise<AttemptRecord[]>;
  saveAttempt(record: AttemptRecord): Promise<void>;
  /** Push pending queue + pull remote delta. Returns merge stats. */
  sync(): Promise<{ pushed: number; pulled: number }>;
}

export const SYNC_QUEUE_KEY = "go-daily.sync.queue.v1";
export const SYNC_FAILED_STORAGE_KEY = "go-daily.sync.failed";
export const MAX_QUEUE_SIZE = 1000;
/** Supabase REST payload sweet spot for bulk inserts. */
const INSERT_BATCH = 500;
/** Exponential backoff schedule (ms), clamped at 30s. */
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
const MAX_RETRIES = 10;
const FLUSH_DEBOUNCE_MS = 500;
// When both IndexedDB and a direct upload fail, keep this tab's unsent
// records by owner. Shared local history cannot establish account ownership.
const memoryQueues = new Map<string, AttemptRecord[]>();

type AttemptRow = {
  user_id: string;
  puzzle_id: string;
  date: string;
  user_move_x: number | null;
  user_move_y: number | null;
  correct: boolean;
  client_solved_at_ms: number;
};

function toRow(userId: string, a: AttemptRecord): AttemptRow {
  return {
    user_id: userId,
    puzzle_id: a.puzzleId,
    date: a.date,
    user_move_x: a.userMove?.x ?? null,
    user_move_y: a.userMove?.y ?? null,
    correct: a.correct,
    client_solved_at_ms: a.solvedAtMs,
  };
}

function fromRow(row: {
  puzzle_id: string;
  date: string;
  user_move_x: number | null;
  user_move_y: number | null;
  correct: boolean;
  client_solved_at_ms: number | string;
}): AttemptRecord {
  return {
    puzzleId: row.puzzle_id,
    date: row.date,
    userMove:
      row.user_move_x != null && row.user_move_y != null
        ? { x: row.user_move_x, y: row.user_move_y }
        : null,
    correct: row.correct,
    solvedAtMs: Number(row.client_solved_at_ms),
  };
}

// The original unscoped queue has no proof of ownership. Only an
// account-specific key can be flushed, even after a sign-out/sign-in.
function queueKey(userId?: string): string {
  return userId ? `${SYNC_QUEUE_KEY}:${userId}` : SYNC_QUEUE_KEY;
}

// A read followed by a separate set/del loses concurrent work in other tabs.
// idb-keyval runs the updater inside a single readwrite transaction.
async function updateQueue(key: string, change: (queue: AttemptRecord[]) => AttemptRecord[]) {
  let next: AttemptRecord[] = [];
  await update<AttemptRecord[] | undefined>(key, (current = []) => {
    next = change(current);
    return next.length ? next : undefined;
  });
  return next;
}

function dedupeAttempts(records: AttemptRecord[]): AttemptRecord[] {
  const seen = new Set<string>();
  const deduped: AttemptRecord[] = [];
  for (const record of records) {
    const key = attemptKey(record);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(record);
  }
  return deduped;
}

function withoutRevealToken(record: AttemptRecord): AttemptRecord {
  const syncable = { ...record };
  delete syncable.revealToken;
  return syncable;
}

/** Legacy callers without a user id can still stage records, but cannot upload them. */
export async function queueAttempts(records: AttemptRecord[], userId?: string): Promise<void> {
  if (records.length === 0) return;
  const incoming = records.map(withoutRevealToken);
  // Retain the newest pending records on overflow. The full history is local.
  await updateQueue(queueKey(userId), (current) =>
    dedupeAttempts([...current, ...incoming]).slice(-MAX_QUEUE_SIZE),
  );
}

function markFailure(failed: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (failed) {
      window.localStorage.setItem(SYNC_FAILED_STORAGE_KEY, new Date().toISOString());
    } else {
      window.localStorage.removeItem(SYNC_FAILED_STORAGE_KEY);
    }
  } catch {
    // Sync status is diagnostic only; never crash gameplay if storage is blocked.
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Anonymous implementation: transparent localStorage passthrough.
// ---------------------------------------------------------------------------
function createAnonSyncStorage(): SyncStorage {
  return {
    async getAttempts() {
      return loadLocalAttempts();
    },
    async saveAttempt(record) {
      saveLocalAttempt(record);
    },
    async sync() {
      return { pushed: 0, pulled: 0 };
    },
  };
}

/** PostgREST caps a single response, so pull remote history in pages instead
 *  of a fixed `.limit()` that silently truncates heavy users' attempt history
 *  (and with it their stats / SRS reconstruction on a fresh device). */
export const REMOTE_PAGE_SIZE = 1000;
/** Defensive upper bound so a misbehaving backend can't spin this forever. */
const REMOTE_MAX_PAGES = 50;

async function fetchAllRemoteAttempts(
  supabase: ReturnType<typeof createClient>,
  userId: string,
): Promise<AttemptRecord[]> {
  const all = new Map<string, AttemptRecord>();
  let pageSize = REMOTE_PAGE_SIZE;
  let from = 0;
  for (let page = 0; page < REMOTE_MAX_PAGES; page++) {
    const { data, error, count } = await supabase
      .from("attempts")
      .select(
        "puzzle_id, date, user_move_x, user_move_y, correct, client_solved_at_ms",
        from === 0 ? { count: "exact" } : {},
      )
      .eq("user_id", userId)
      .order("client_solved_at_ms", { ascending: false })
      .order("puzzle_id", { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      throw new Error(`failed to fetch remote attempts: ${error.message}`);
    }

    const rows = data ?? [];
    if (!rows.length) break;
    // Use the initial count only to detect a smaller PostgREST cap. An
    // insert during pagination can make the initial count stale.
    if (page === 0 && count != null && count > rows.length) pageSize = rows.length;
    from += rows.length;
    for (const row of rows) {
      const record = fromRow(row);
      all.set(attemptKey(record), record);
    }
    if (rows.length < pageSize) break;
  }
  return Array.from(all.values());
}

// ---------------------------------------------------------------------------
// Authed implementation: double-write + persistent retry queue.
// ---------------------------------------------------------------------------
function createAuthedSyncStorage(userId: string): SyncStorage & { flush(): Promise<number> } {
  const supabase = createClient();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let flushInFlight: Promise<number> | null = null;

  const key = queueKey(userId);

  function pending(stored: AttemptRecord[]): AttemptRecord[] {
    const memory = memoryQueues.get(key);
    return memory ? dedupeAttempts([...stored, ...memory]) : stored;
  }

  async function upload(batch: AttemptRecord[]): Promise<boolean> {
    try {
      const { error } = await supabase.from("attempts").upsert(
        batch.map((a) => toRow(userId, a)),
        {
          onConflict: "user_id,puzzle_id,client_solved_at_ms",
          ignoreDuplicates: true,
        },
      );
      return !error;
    } catch {
      // Treat a rejected request like a returned network error.
      return false;
    }
  }

  async function pushQueueOnce(): Promise<number> {
    let pushed = 0;
    let stored: AttemptRecord[] = [];
    try {
      stored = (await get<AttemptRecord[]>(key)) ?? [];
    } catch {
      if (!memoryQueues.has(key)) {
        markFailure(true);
        return 0;
      }
    }
    try {
      let queue = pending(stored);
      if (!queue.length) return 0;
      let attempt = 0;
      while (queue.length > 0 && attempt < MAX_RETRIES) {
        const batch = queue.slice(0, INSERT_BATCH);
        if (await upload(batch)) {
          const sent = new Set(batch.map(attemptKey));
          pushed += batch.length;
          // New attempts may have arrived while the request was in flight.
          const unsent = (current: AttemptRecord[]) =>
            current.filter((a) => !sent.has(attemptKey(a)));
          const memory = memoryQueues.get(key);
          if (memory) {
            const remaining = unsent(memory);
            if (remaining.length) memoryQueues.set(key, remaining);
            else memoryQueues.delete(key);
          }
          if (stored.length) stored = await updateQueue(key, unsent);
          queue = pending(stored);
          attempt = 0;
        } else if (++attempt < MAX_RETRIES) {
          await sleep(BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)]);
        }
      }
      markFailure(queue.length > 0);
    } catch {
      // A failed IndexedDB acknowledgement leaves pending data intact.
      markFailure(true);
    }
    return pushed;
  }

  function scheduleFlush(): void {
    if (flushTimer) return;
    flushTimer = setTimeout(async () => {
      flushTimer = null;
      await runFlush();
    }, FLUSH_DEBOUNCE_MS);
  }

  async function runFlush(): Promise<number> {
    if (flushInFlight) return flushInFlight;
    flushInFlight = pushQueueOnce().finally(() => {
      flushInFlight = null;
    });
    return flushInFlight;
  }

  return {
    flush: runFlush,
    async getAttempts() {
      return loadLocalAttempts();
    },
    async saveAttempt(record) {
      saveLocalAttempt(record);
      // The review page applies synced attempts once in the profile's time zone.
      try {
        await queueAttempts([record], userId);
        scheduleFlush();
      } catch {
        const entry = withoutRevealToken(record);
        void upload([entry]).then((delivered) => {
          if (delivered) return;
          const queued = memoryQueues.get(key) ?? [];
          memoryQueues.set(key, dedupeAttempts([...queued, entry]).slice(-MAX_QUEUE_SIZE));
          markFailure(true);
        });
      }
    },
    async sync() {
      const pushed = await runFlush();

      let remote: AttemptRecord[];
      try {
        remote = await fetchAllRemoteAttempts(supabase, userId);
      } catch {
        return { pushed, pulled: 0 };
      }

      const local = loadLocalAttempts();
      const seen = new Set(local.map(attemptKey));
      const toAdd = remote.filter((r) => !seen.has(attemptKey(r)));
      if (toAdd.length > 0) {
        replaceLocalAttempts([...local, ...toAdd]);
      }
      return { pushed, pulled: toAdd.length };
    },
  };
}

export async function fetchRemoteAttempts(userId: string): Promise<AttemptRecord[]> {
  return fetchAllRemoteAttempts(createClient(), userId);
}

export function createSyncStorage(userId: string | null): SyncStorage {
  return userId ? createAuthedSyncStorage(userId) : createAnonSyncStorage();
}

/** Online events can fan out to many tabs. Only explicit syncs pull history. */
export async function flushSyncQueue(userId: string): Promise<number> {
  return userId ? createAuthedSyncStorage(userId).flush() : 0;
}
