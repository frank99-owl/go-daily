import { describe, expect, it, vi } from "vitest";

import { todayLocalKey } from "@/lib/dateUtils";
import { computeStreak, createAttemptRecord } from "@/lib/storage/storage";

it("counts a multi-year streak once per day and allows today to be unfinished", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(2025, 0, 2, 12));
    const solved = Array.from({ length: 401 }, (_, offset) =>
      createAttemptRecord({
        puzzleId: "p1",
        date: todayLocalKey(new Date(2025, 0, 2 - offset)),
        correct: true,
        userMove: null,
      }),
    );
    expect(computeStreak(solved)).toBe(401);
    expect(computeStreak(solved.slice(1))).toBe(400);
    solved[3].correct = false;
    expect(computeStreak([...solved, solved[1]])).toBe(3);
  } finally {
    vi.useRealTimers();
  }
});

describe("createAttemptRecord", () => {
  it("defaults the attempt date to the actual local day", () => {
    const realDate = Date;

    class MockDate extends Date {
      constructor(...args: ConstructorParameters<typeof Date>) {
        if (args.length > 0) {
          super(...args);
        } else {
          super("2026-04-20T10:11:12");
        }
      }

      static override now() {
        return new realDate("2026-04-20T10:11:12").getTime();
      }
    }

    globalThis.Date = MockDate as unknown as DateConstructor;

    try {
      const record = createAttemptRecord({
        puzzleId: "cld-001",
        userMove: { x: 18, y: 0 },
        correct: true,
      });

      expect(record.date).toBe("2026-04-20");
      expect(record.solvedAtMs).toBe(new realDate("2026-04-20T10:11:12").getTime());
    } finally {
      globalThis.Date = realDate;
    }
  });

  it("allows callers to override the date explicitly", () => {
    const record = createAttemptRecord({
      puzzleId: "cld-002",
      userMove: { x: 17, y: 0 },
      correct: false,
      date: "2026-04-21",
      solvedAtMs: 123,
    });

    expect(record.date).toBe("2026-04-21");
    expect(record.solvedAtMs).toBe(123);
  });

  it("stores the reveal token when the attempt API returns one", () => {
    const record = createAttemptRecord({
      puzzleId: "cld-003",
      userMove: { x: 4, y: 4 },
      correct: true,
      date: "2026-04-21",
      solvedAtMs: 456,
      revealToken: "token",
    });

    expect(record.revealToken).toBe("token");
  });
});
