import { beforeEach, describe, expect, it, vi } from "vitest";

const first = {
  puzzleId: "p1",
  date: "2026-04-21",
  userMove: { x: 3, y: 4 },
  correct: false,
  solvedAtMs: 100,
};
const second = { ...first, correct: true, solvedAtMs: 200 };

describe("attempts when storage is unavailable", () => {
  beforeEach(() => {
    vi.resetModules();
    window.localStorage = {
      getItem: vi.fn(),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0,
    };
  });

  it("keeps a denied read isolated and never replaces unreadable history", async () => {
    const { getAttemptFor, loadAttempts, isAttemptStorageTemporary, saveAttempt } =
      await import("@/lib/storage/storage");
    vi.mocked(window.localStorage.getItem).mockImplementationOnce(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    saveAttempt(first);
    saveAttempt(second);
    expect(isAttemptStorageTemporary()).toBe(true);
    expect(loadAttempts()).toEqual([first, second]);
    expect(getAttemptFor("p1")).toEqual(second);
    expect(window.localStorage.setItem).not.toHaveBeenCalled();
    expect(window.localStorage.removeItem).not.toHaveBeenCalled();
  });

  it("keeps existing history and the latest move in memory when storage fills up", async () => {
    const { loadAttempts, isAttemptStorageTemporary, saveAttempt, replaceAttempts } =
      await import("@/lib/storage/storage");
    const writes = vi.mocked(window.localStorage.setItem);
    replaceAttempts([first]);
    vi.mocked(window.localStorage.getItem).mockReturnValue(writes.mock.calls[0][1]);
    writes.mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    saveAttempt(second);
    expect(isAttemptStorageTemporary()).toBe(true);
    expect(loadAttempts()).toEqual([first, second]);
    const { importUserData } = await import("@/lib/storage/exportData");
    const backup = JSON.stringify({
      version: 1,
      app: "go-daily",
      data: { attempts: [{ ...first, puzzleId: "another" }] },
    });
    expect(importUserData(backup).ok).toBe(false);
    expect(loadAttempts()).toEqual([first, second]);
  });

  it("preserves the original when quota blocks the recovery copy", async () => {
    const { ATTEMPTS_STORAGE_KEY, isAttemptStorageTemporary, loadAttempts, saveAttempt } =
      await import("@/lib/storage/storage");
    const { getRecoveryKey } = await import("@/lib/storage/storageIntegrity");
    vi.mocked(window.localStorage.getItem).mockReturnValue("truncated{");
    vi.mocked(window.localStorage.setItem).mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError");
    });

    saveAttempt(first);
    saveAttempt(second);
    expect(isAttemptStorageTemporary()).toBe(true);
    expect(loadAttempts()).toEqual([first, second]);
    expect(window.localStorage.setItem).toHaveBeenCalledExactlyOnceWith(
      getRecoveryKey(ATTEMPTS_STORAGE_KEY),
      expect.stringContaining("truncated{"),
    );
    expect(window.localStorage.removeItem).not.toHaveBeenCalled();
  });
});
