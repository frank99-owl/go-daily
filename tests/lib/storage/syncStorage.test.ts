import * as idb from "idb-keyval";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createSyncStorage,
  fetchRemoteAttempts,
  flushSyncQueue,
  MAX_QUEUE_SIZE,
  queueAttempts,
  REMOTE_PAGE_SIZE,
  SYNC_FAILED_STORAGE_KEY,
  SYNC_QUEUE_KEY,
} from "@/lib/storage/syncStorage";
import type { AttemptRecord } from "@/types";

// ---------------------------------------------------------------------------
// Mocks: idb-keyval uses a real IndexedDB in browsers; jsdom does not have it,
// so use an in-memory Map with atomic updates.
// ---------------------------------------------------------------------------
const idbStore = new Map<string, AttemptRecord[] | undefined>();
const userQueueKey = `${SYNC_QUEUE_KEY}:user-1`;

vi.mock("idb-keyval", () => ({
  get: vi.fn(async (key: string) => idbStore.get(key)),
  update: vi.fn(
    async (key: string, change: (value?: AttemptRecord[]) => AttemptRecord[] | undefined) => {
      idbStore.set(key, change(idbStore.get(key)));
    },
  ),
}));

// ---------------------------------------------------------------------------
// Mocks: localStorage helpers used by ./storage — simulate with a plain Map.
// ---------------------------------------------------------------------------
const localAttempts: AttemptRecord[] = [];

vi.mock("@/lib/storage/storage", () => ({
  loadAttempts: vi.fn(() => [...localAttempts]),
  saveAttempt: vi.fn((record: AttemptRecord) => {
    localAttempts.push(record);
  }),
  replaceAttempts: vi.fn((records: AttemptRecord[]) => {
    localAttempts.length = 0;
    localAttempts.push(...records);
  }),
}));

// ---------------------------------------------------------------------------
// Mocks: Supabase browser client — configurable upsert / select handlers.
// ---------------------------------------------------------------------------
type UpsertHandler = (rows: unknown[]) => { error: unknown } | Promise<{ error: unknown }>;
type SelectResult = { data: unknown[] | null; error: unknown; count?: number };
type SelectHandler = (from: number, to: number) => SelectResult | Promise<SelectResult>;
const orderBy = vi.fn().mockReturnThis();
const from = vi.fn(() => ({
  upsert: async (rows: unknown[]) => upsertHandler(rows),
  select: () => ({
    eq: () => ({
      order: orderBy,
      range: (start: number, end: number) => selectHandler(start, end),
    }),
  }),
}));

let upsertHandler: UpsertHandler = () => ({ error: null });
let selectHandler: SelectHandler = () => ({ data: [], error: null });

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ from }),
}));

// ---------------------------------------------------------------------------

function makeAttempt(i: number): AttemptRecord {
  return {
    puzzleId: `p-${i}`,
    date: "2026-04-22",
    userMove: { x: 1, y: 1 },
    correct: i % 2 === 0,
    solvedAtMs: 1_700_000_000_000 + i,
  };
}

beforeEach(() => {
  idbStore.clear();
  localAttempts.length = 0;
  upsertHandler = () => ({ error: null });
  selectHandler = () => ({ data: [], error: null });
  vi.clearAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("syncStorage — anonymous", () => {
  it("passes through to localStorage and never touches the queue", async () => {
    const store = createSyncStorage(null);
    await store.saveAttempt(makeAttempt(1));
    await store.saveAttempt(makeAttempt(2));

    expect((await store.getAttempts()).length).toBe(2);
    expect(idbStore.size).toBe(0);

    const result = await store.sync();
    expect(result).toEqual({ pushed: 0, pulled: 0 });
  });
});

describe("syncStorage — authed", () => {
  it("double-writes and enqueues pending attempts", async () => {
    const store = createSyncStorage("user-1");
    await store.saveAttempt(makeAttempt(1));
    await store.saveAttempt(makeAttempt(2));

    expect(localAttempts.length).toBe(2);
    const queue = idbStore.get(userQueueKey);
    expect(queue).toHaveLength(2);
    expect(queue?.[0]?.puzzleId).toBe("p-1");
  });

  it("keeps simultaneous enqueues from independent tabs, including retries on the same puzzle", async () => {
    const first = makeAttempt(1);
    const retry = { ...first, solvedAtMs: first.solvedAtMs + 1 };
    await Promise.all([
      createSyncStorage("user-1").saveAttempt(first),
      createSyncStorage("user-1").saveAttempt(retry),
    ]);
    expect(idbStore.get(userQueueKey)).toEqual([first, retry]);
  });

  it("never assigns another account's pending attempts or unowned legacy rows to the active user", async () => {
    const legacy = [makeAttempt(0)];
    idbStore.set(SYNC_QUEUE_KEY, legacy);
    const sent: unknown[] = [];
    upsertHandler = (rows) => {
      sent.push(...rows);
      return { error: null };
    };
    await createSyncStorage("user-1").saveAttempt(makeAttempt(1));
    await createSyncStorage("user-2").saveAttempt(makeAttempt(2));
    expect(await flushSyncQueue("")).toBe(0);
    expect(await flushSyncQueue("user-2")).toBe(1);
    expect(sent).toEqual([expect.objectContaining({ user_id: "user-2", puzzle_id: "p-2" })]);
    expect(await flushSyncQueue("user-1")).toBe(1);
    expect(sent[1]).toMatchObject({ user_id: "user-1", puzzle_id: "p-1" });
    expect(idbStore.get(SYNC_QUEUE_KEY)).toEqual(legacy);
  });

  it("drains attempts added during an in-flight upload without replaying its first batch", async () => {
    const store = createSyncStorage("user-1");
    const attempts = [makeAttempt(1), makeAttempt(2)];
    await store.saveAttempt(attempts[0]);
    const sent: unknown[] = [];
    upsertHandler = async (rows) => {
      sent.push(...rows);
      if (sent.length === 1) await store.saveAttempt(attempts[1]);
      return { error: null };
    };
    expect((await store.sync()).pushed).toBe(2);
    expect(sent).toEqual([
      expect.objectContaining({ puzzle_id: "p-1" }),
      expect.objectContaining({ puzzle_id: "p-2" }),
    ]);
    expect(idbStore.get(userQueueKey)).toBeUndefined();
  });

  it("leaves SRS scheduling to the profile-timezone review page once attempts have synced", async () => {
    const store = createSyncStorage("user-1");
    await store.saveAttempt(makeAttempt(1));
    expect(from).not.toHaveBeenCalled();
    await store.sync();
    expect(from).toHaveBeenCalledWith("attempts");
    expect(from).not.toHaveBeenCalledWith("srs_cards");
  });

  it("retains a batch for idempotent retry if acknowledging the upload fails", async () => {
    const store = createSyncStorage("user-1");
    await store.saveAttempt(makeAttempt(1));
    vi.mocked(idb.update).mockRejectedValueOnce(new Error("quota"));
    await store.sync();
    expect(idbStore.get(userQueueKey)).toEqual([makeAttempt(1)]);
    expect(window.localStorage.setItem).toHaveBeenCalledWith(
      SYNC_FAILED_STORAGE_KEY,
      expect.any(String),
    );
    expect((await store.sync()).pushed).toBe(1);
    expect(idbStore.get(userQueueKey)).toBeUndefined();
  });

  it("saves locally and attempts one proof-free upload when IndexedDB is denied", async () => {
    const store = createSyncStorage("user-1");
    const record = { ...makeAttempt(1), revealToken: "temporary-proof" };
    const sent: unknown[] = [];
    upsertHandler = (rows) => {
      sent.push(...rows);
      return { error: null };
    };
    vi.mocked(idb.update).mockRejectedValueOnce(new Error("denied"));
    await store.saveAttempt(record);
    await vi.runAllTimersAsync();
    expect(localAttempts).toEqual([record]);
    expect(sent).toEqual([expect.objectContaining({ user_id: "user-1", puzzle_id: "p-1" })]);
    expect(JSON.stringify(sent)).not.toContain(record.revealToken);
    expect(window.localStorage.setItem).not.toHaveBeenCalledWith(
      SYNC_FAILED_STORAGE_KEY,
      expect.any(String),
    );
  });

  it("retries a failed direct upload on the next flush for its owner, even without IndexedDB", async () => {
    const record = { ...makeAttempt(3), revealToken: "temporary-proof" };
    const sent: unknown[] = [];
    upsertHandler = (rows) => {
      sent.push(...rows);
      return { error: sent.length === 1 ? new Error("offline") : null };
    };
    vi.mocked(idb.update).mockRejectedValueOnce(new Error("denied"));
    await createSyncStorage("user-1").saveAttempt(record);
    await vi.runAllTimersAsync();
    expect(window.localStorage.setItem).toHaveBeenCalledWith(
      SYNC_FAILED_STORAGE_KEY,
      expect.any(String),
    );
    expect(await flushSyncQueue("user-2")).toBe(0);
    vi.mocked(idb.get).mockRejectedValueOnce(new Error("denied"));
    expect(await flushSyncQueue("user-1")).toBe(1);
    expect(await flushSyncQueue("user-1")).toBe(0);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(JSON.stringify(sent)).not.toContain(record.revealToken);
    expect(window.localStorage.removeItem).toHaveBeenCalledWith(SYNC_FAILED_STORAGE_KEY);
  });

  it("caps queue at MAX_QUEUE_SIZE, dropping oldest", async () => {
    const store = createSyncStorage("user-1");
    const seeded = Array.from({ length: MAX_QUEUE_SIZE - 1 }, (_, i) => makeAttempt(i));
    idbStore.set(userQueueKey, seeded);

    await store.saveAttempt(makeAttempt(9000));
    await store.saveAttempt(makeAttempt(9001));

    const queue = idbStore.get(userQueueKey);
    expect(queue).toHaveLength(MAX_QUEUE_SIZE);
    expect(queue?.at(-1)?.puzzleId).toBe("p-9001");
    expect(queue?.[0]?.puzzleId).toBe("p-1");
  });

  it("sync() flushes queue on successful upsert and clears IDB", async () => {
    const store = createSyncStorage("user-1");
    await store.saveAttempt(makeAttempt(1));
    await store.saveAttempt(makeAttempt(2));
    expect(idbStore.get(userQueueKey)).toHaveLength(2);

    const upsertCalls: number[] = [];
    upsertHandler = (rows) => {
      upsertCalls.push(rows.length);
      return { error: null };
    };

    const { pushed } = await store.sync();
    expect(pushed).toBe(2);
    expect(upsertCalls).toEqual([2]);
    expect(idbStore.get(userQueueKey)).toBeUndefined();
  });

  it("sync() returns pulled=0 and does not duplicate when every remote row is already local", async () => {
    const store = createSyncStorage("user-1");
    localAttempts.push(makeAttempt(1));
    localAttempts.push(makeAttempt(2));

    selectHandler = () => ({
      data: [
        {
          puzzle_id: "p-1",
          date: "2026-04-22",
          user_move_x: 1,
          user_move_y: 1,
          correct: false,
          client_solved_at_ms: 1_700_000_000_001,
        },
        {
          puzzle_id: "p-2",
          date: "2026-04-22",
          user_move_x: 1,
          user_move_y: 1,
          correct: true,
          client_solved_at_ms: 1_700_000_000_002,
        },
      ],
      error: null,
    });

    const { pulled } = await store.sync();
    expect(pulled).toBe(0);
    expect(localAttempts).toHaveLength(2);
  });

  it("sync() returns pulled=0 when the remote select errors", async () => {
    const store = createSyncStorage("user-1");
    selectHandler = () => ({ data: null, error: { message: "select failed" } });

    const result = await store.sync();
    expect(result).toEqual({ pushed: 0, pulled: 0 });
  });

  it("sync() leaves the queue intact when upsert returns an error", async () => {
    // Each retry sleeps via setTimeout — fake them to keep the test fast.
    const store = createSyncStorage("user-1");
    await store.saveAttempt(makeAttempt(1));
    expect(idbStore.get(userQueueKey)).toHaveLength(1);

    upsertHandler = () => ({ error: { message: "remote down" } });

    const syncPromise = store.sync();
    // Each retry schedules its own sleep, so a single advanceBy call only
    // fires the first timer. runAllTimersAsync keeps draining as new timers
    // are queued, letting the retry loop reach MAX_RETRIES.
    await vi.runAllTimersAsync();
    const result = await syncPromise;

    expect(result.pushed).toBe(0);
    const queue = idbStore.get(userQueueKey);
    expect(queue).toHaveLength(1);
    expect(queue?.[0]?.puzzleId).toBe("p-1");
  });

  it("sync() with an empty queue makes no upsert call", async () => {
    const store = createSyncStorage("user-1");
    let upsertCalls = 0;
    upsertHandler = () => {
      upsertCalls += 1;
      return { error: null };
    };

    const result = await store.sync();
    expect(result).toEqual({ pushed: 0, pulled: 0 });
    expect(upsertCalls).toBe(0);
  });

  it("sync() pulls remote attempts missing locally and merges", async () => {
    const store = createSyncStorage("user-1");
    localAttempts.push(makeAttempt(1));

    selectHandler = () => ({
      data: [
        {
          puzzle_id: "p-1",
          date: "2026-04-22",
          user_move_x: 1,
          user_move_y: 1,
          correct: true,
          client_solved_at_ms: 1_700_000_000_001,
        },
        {
          puzzle_id: "p-remote",
          date: "2026-04-22",
          user_move_x: 3,
          user_move_y: 3,
          correct: false,
          client_solved_at_ms: 1_700_000_000_999,
        },
      ],
      error: null,
    });

    const { pulled } = await store.sync();
    expect(pulled).toBe(1);
    expect(localAttempts.find((a) => a.puzzleId === "p-remote")).toBeTruthy();
  });

  it("sync() paginates remote history beyond a single page (no 10k truncation)", async () => {
    const store = createSyncStorage("user-1");
    // A full first page forces a second fetch; the overflow row would have been
    // dropped by the old fixed `.limit()` path.
    const firstPage = Array.from({ length: REMOTE_PAGE_SIZE }, (_, i) => ({
      puzzle_id: `p-${i}`,
      date: "2026-04-22",
      user_move_x: 1,
      user_move_y: 1,
      correct: true,
      client_solved_at_ms: 1_700_000_000_000 + i,
    }));
    const secondPage = [
      {
        puzzle_id: "p-overflow",
        date: "2026-04-22",
        user_move_x: 2,
        user_move_y: 2,
        correct: false,
        client_solved_at_ms: 1_700_000_500_000,
      },
    ];
    const pages: unknown[][] = [firstPage, secondPage];
    let call = 0;
    selectHandler = () => ({ data: pages[call++] ?? [], error: null });

    const { pulled } = await store.sync();
    expect(call).toBe(2); // proves a second page was actually requested
    expect(pulled).toBe(REMOTE_PAGE_SIZE + 1);
    expect(localAttempts.find((a) => a.puzzleId === "p-overflow")).toBeTruthy();
  });
});

describe("queueAttempts (unowned legacy records)", () => {
  it("dedupes by attemptKey across separate enqueue calls", async () => {
    const a = makeAttempt(1);
    await queueAttempts([a]);
    // Second call with the same record should not duplicate.
    await queueAttempts([a, makeAttempt(2)]);

    const queue = idbStore.get(SYNC_QUEUE_KEY);
    expect(queue).toHaveLength(2);
    expect(queue?.map((r) => r.puzzleId).sort()).toEqual(["p-1", "p-2"]);
  });

  it("is a no-op for an empty input", async () => {
    await queueAttempts([]);
    expect(idbStore.get(SYNC_QUEUE_KEY)).toBeUndefined();
  });

  it("trims to MAX_QUEUE_SIZE when overflow occurs in one call", async () => {
    const records = Array.from({ length: MAX_QUEUE_SIZE + 5 }, (_, i) => makeAttempt(i));
    await queueAttempts(records);

    const queue = idbStore.get(SYNC_QUEUE_KEY);
    expect(queue).toHaveLength(MAX_QUEUE_SIZE);
    // Oldest few are dropped; most recent retained.
    expect(queue?.at(-1)?.puzzleId).toBe(`p-${MAX_QUEUE_SIZE + 4}`);
  });
});

describe("fetchRemoteAttempts", () => {
  it("decodes Supabase rows to AttemptRecord[]", async () => {
    selectHandler = () => ({
      data: [
        {
          puzzle_id: "p-1",
          date: "2026-04-22",
          user_move_x: 4,
          user_move_y: 5,
          correct: true,
          // Supabase int8 columns can come back as strings — verify Number() coerces.
          client_solved_at_ms: "1700000000123",
        },
        {
          puzzle_id: "p-pass",
          date: "2026-04-22",
          user_move_x: null,
          user_move_y: null,
          correct: false,
          client_solved_at_ms: 1_700_000_000_456,
        },
      ],
      error: null,
    });

    const records = await fetchRemoteAttempts("user-1");
    expect(records).toHaveLength(2);
    expect(records[0]).toEqual({
      puzzleId: "p-1",
      date: "2026-04-22",
      userMove: { x: 4, y: 5 },
      correct: true,
      solvedAtMs: 1_700_000_000_123,
    });
    // userMove becomes null when either coord column is null
    expect(records[1].userMove).toBeNull();
  });

  it("keeps every original attempt across capped pages and a concurrent insert", async () => {
    const rows = ["a", "b", "c", "d"].map((puzzle_id) => ({
      puzzle_id,
      date: "2026-04-22",
      user_move_x: null,
      user_move_y: null,
      correct: false,
      client_solved_at_ms: 123,
    }));
    const starts: number[] = [];
    selectHandler = (start) => {
      starts.push(start);
      // A newer row shifts the boundary after the first page. Page two
      // repeats b, so four returned rows still cover only three attempts.
      const current = start === 0 ? rows : [{ ...rows[0], client_solved_at_ms: 124 }, ...rows];
      return {
        data: current.slice(start, start + 2),
        count: start === 0 ? 4 : undefined,
        error: null,
      };
    };
    expect((await fetchRemoteAttempts("user-1")).map((a) => a.puzzleId)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(starts).toEqual([0, 2, 4]);
    expect(orderBy).toHaveBeenCalledWith("puzzle_id", { ascending: true });
  });

  it("returns an empty array when the remote responds with no rows", async () => {
    selectHandler = () => ({ data: null, error: null });
    const records = await fetchRemoteAttempts("user-1");
    expect(records).toEqual([]);
  });

  it("reads past the initial count when an insert lands inside a later full page", async () => {
    const original = Array.from({ length: 2 * REMOTE_PAGE_SIZE }, (_, i) => ({
      puzzle_id: `p-${i}`,
      date: "2026-04-22",
      user_move_x: null,
      user_move_y: null,
      correct: true,
      client_solved_at_ms: 1_700_000_000_000 - 2 * i,
    }));
    const index = REMOTE_PAGE_SIZE + 201;
    const added = {
      ...original[index],
      client_solved_at_ms: original[index].client_solved_at_ms + 1,
    };
    const current = [...original.slice(0, index), added, ...original.slice(index)];
    selectHandler = (start, end) => ({
      data: (start === 0 ? original : current).slice(start, end + 1),
      count: start === 0 ? original.length : undefined,
      error: null,
    });
    const records = await fetchRemoteAttempts("user-1");
    expect(records).toHaveLength(original.length + 1);
    expect(records.at(-1)?.puzzleId).toBe(original.at(-1)?.puzzle_id);
  });

  it("throws when the select returns an error", async () => {
    selectHandler = () => ({ data: null, error: { message: "RLS denied" } });
    await expect(fetchRemoteAttempts("user-1")).rejects.toThrow(
      /failed to fetch remote attempts: RLS denied/,
    );
  });
});

describe("flushSyncQueue convenience helper", () => {
  it("drains the queue without fetching the entire remote history", async () => {
    // Seed the queue directly so the helper has something to push.
    idbStore.set(userQueueKey, [makeAttempt(1), makeAttempt(2), makeAttempt(3)]);
    const select = vi.fn(() => ({ data: [], error: null }));
    selectHandler = select;

    const pushed = await flushSyncQueue("user-1");
    expect(pushed).toBe(3);
    expect(idbStore.get(userQueueKey)).toBeUndefined();
    expect(select).not.toHaveBeenCalled();
    await createSyncStorage("user-1").sync();
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("returns 0 when the queue is empty", async () => {
    const pushed = await flushSyncQueue("user-1");
    expect(pushed).toBe(0);
    expect(from).not.toHaveBeenCalled();
  });
});

describe("markFailure side-effect on localStorage", () => {
  it("sets a failure marker when the queue is not drained", async () => {
    const setSpy = vi.spyOn(window.localStorage, "setItem");
    const store = createSyncStorage("user-1");
    await store.saveAttempt(makeAttempt(1));

    upsertHandler = () => ({ error: { message: "down" } });
    const p = store.sync();
    await vi.runAllTimersAsync();
    await p;

    const failedCalls = setSpy.mock.calls.filter(([key]) => key === SYNC_FAILED_STORAGE_KEY);
    expect(failedCalls.length).toBeGreaterThan(0);
  });

  it("clears the failure marker after a successful drain", async () => {
    const removeSpy = vi.spyOn(window.localStorage, "removeItem");
    idbStore.set(userQueueKey, [makeAttempt(1)]);

    await flushSyncQueue("user-1");
    expect(removeSpy).toHaveBeenCalledWith(SYNC_FAILED_STORAGE_KEY);
  });
});
