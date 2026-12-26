import * as idb from "idb-keyval";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  createSyncStorage,
  SYNC_FAILED_STORAGE_KEY,
  SYNC_QUEUE_KEY,
} from "../../../lib/storage/syncStorage";

const userQueueKey = `${SYNC_QUEUE_KEY}:user_123`;
const store = new Map<string, unknown>();
vi.mock("idb-keyval", () => ({
  get: vi.fn(async (key) => store.get(key)),
  update: vi.fn(async (key, change) => {
    store.set(key, change(store.get(key)));
  }),
}));

vi.mock("../../../lib/storage/storage", () => ({
  loadAttempts: vi.fn(() => []),
  replaceAttempts: vi.fn(),
  saveAttempt: vi.fn(),
}));

const mockUpsert = vi.fn();
const mockSelect = vi.fn();

vi.mock("../../../lib/supabase/client", () => ({
  createClient: vi.fn(() => ({
    from: vi.fn((table) => {
      if (table === "attempts") {
        return {
          upsert: mockUpsert,
          select: mockSelect,
        };
      }
      return {};
    }),
  })),
}));

describe("SyncStorage Queue & Backoff Mechanism", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    store.clear();

    // Default mocks
    mockUpsert.mockResolvedValue({ error: null });
    mockSelect.mockReturnValue({
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: vi.fn().mockResolvedValue({ data: [], error: null }),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const dummyAttempt = {
    puzzleId: "p1",
    date: "2023-10-01",
    userMove: { x: 1, y: 1 },
    correct: true,
    solvedAtMs: 1696118400000,
    revealToken: "local-reveal-token",
  };

  it("queues attempt and flushes on success", async () => {
    const storage = createSyncStorage("user_123");

    await storage.saveAttempt(dummyAttempt);

    const queue = await idb.get(userQueueKey);
    expect(queue).toHaveLength(1);
    expect(queue[0].puzzleId).toBe("p1");
    expect(queue[0]).not.toHaveProperty("revealToken");

    await vi.runAllTimersAsync();

    expect(mockUpsert).toHaveBeenCalledTimes(1);

    const queueAfter = await idb.get(userQueueKey);
    expect(queueAfter).toBeUndefined();
  });

  it("backs off on failure and eventually succeeds", async () => {
    const storage = createSyncStorage("user_123");

    // Fails twice, succeeds on the 3rd
    mockUpsert
      .mockResolvedValueOnce({ error: { message: "Network error 1" } })
      .mockResolvedValueOnce({ error: { message: "Network error 2" } })
      .mockResolvedValue({ error: null });

    await storage.saveAttempt(dummyAttempt);

    // Trigger debounce timer (500ms)
    await vi.advanceTimersByTimeAsync(500);

    // Initial upsert resolves with error
    await vi.advanceTimersByTimeAsync(1);

    // 1st retry sleep (1000ms)
    await vi.advanceTimersByTimeAsync(1000);

    // 2nd retry sleep (2000ms)
    await vi.advanceTimersByTimeAsync(2000);

    // Flush everything
    await vi.runAllTimersAsync();

    expect(mockUpsert).toHaveBeenCalledTimes(3);

    const queueAfter = await idb.get(userQueueKey);
    expect(queueAfter).toBeUndefined();
  });

  it("retries a rejected network request using the original deduplication key", async () => {
    mockUpsert.mockRejectedValueOnce(new Error("offline"));
    const storage = createSyncStorage("user_123");
    await storage.saveAttempt(dummyAttempt);
    await vi.runAllTimersAsync();
    expect(mockUpsert).toHaveBeenCalledTimes(2);
    expect(mockUpsert.mock.calls[1]).toEqual(mockUpsert.mock.calls[0]);
    expect(mockUpsert.mock.calls[1][1]).toEqual({
      onConflict: "user_id,puzzle_id,client_solved_at_ms",
      ignoreDuplicates: true,
    });
    expect(await idb.get(userQueueKey)).toBeUndefined();
  });

  it("keeps pending work and its failure marker if the scheduled IndexedDB read fails", async () => {
    const storage = createSyncStorage("user_123");
    await storage.saveAttempt(dummyAttempt);
    vi.mocked(idb.get).mockRejectedValueOnce(new Error("blocked"));
    await vi.runAllTimersAsync();
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(window.localStorage.setItem).toHaveBeenCalledWith(
      SYNC_FAILED_STORAGE_KEY,
      expect.any(String),
    );
    expect(window.localStorage.removeItem).not.toHaveBeenCalledWith(SYNC_FAILED_STORAGE_KEY);
    expect(await idb.get(userQueueKey)).toHaveLength(1);
    expect((await storage.sync()).pushed).toBe(1);
    expect(window.localStorage.removeItem).toHaveBeenCalledWith(SYNC_FAILED_STORAGE_KEY);
  });

  it("stops retrying after MAX_RETRIES limit", async () => {
    const storage = createSyncStorage("user_123");

    // Always fail
    mockUpsert.mockResolvedValue({ error: { message: "Persistent network error" } });

    await storage.saveAttempt(dummyAttempt);

    await vi.runAllTimersAsync();
    expect(mockUpsert).toHaveBeenCalledTimes(10);

    // Queue should retain the unsynced item
    const queueAfter = await idb.get(userQueueKey);
    expect(queueAfter).toHaveLength(1);
  });
});
