import { describe, expect, it } from "vitest";

import { pickRandomPuzzle, pickRandomPuzzlePreferUnattempted } from "@/lib/random";
import type { AttemptRecord } from "@/types";

describe("random", () => {
  const puzzles = [{ id: "p1" }, { id: "p2" }, { id: "p3" }];

  const attempts: AttemptRecord[] = [
    {
      puzzleId: "p1",
      date: "2026-04-21",
      userMove: { x: 1, y: 1 },
      correct: true,
      solvedAtMs: 1,
    }, // p1 solved
    {
      puzzleId: "p2",
      date: "2026-04-21",
      userMove: { x: 2, y: 2 },
      correct: false,
      solvedAtMs: 2,
    }, // p2 attempted (wrong)
    // p3 unattempted
  ];

  it("returns a puzzle from 'all'", () => {
    const p = pickRandomPuzzle(puzzles, attempts, "all");
    expect(p).not.toBeNull();
    expect(puzzles.map((x) => x.id)).toContain(p!.id);
  });

  it("returns from 'unattempted'", () => {
    const p = pickRandomPuzzle(puzzles, attempts, "unattempted");
    expect(p?.id).toBe("p3");
  });

  it("returns from 'wrong'", () => {
    const p = pickRandomPuzzle(puzzles, attempts, "wrong");
    expect(p?.id).toBe("p2");
  });

  it("uses the latest result for mistakes even after a previous solve", () => {
    const history = [{ ...attempts[0], solvedAtMs: 3, correct: false }, attempts[0]];
    expect(pickRandomPuzzle(puzzles, history, "wrong")?.id).toBe("p1");
  });

  it("returns null if pool is empty", () => {
    const noMistakesAttempts: AttemptRecord[] = [];
    const p = pickRandomPuzzle(puzzles, noMistakesAttempts, "wrong");
    expect(p).toBeNull();
  });

  it("prefers unattempted ids when picking random practice", () => {
    expect(pickRandomPuzzlePreferUnattempted(puzzles, ["p1", "p2"])?.id).toBe("p3");
  });

  it("falls back to the full pool when every puzzle was attempted", () => {
    const p = pickRandomPuzzlePreferUnattempted(puzzles, ["p1", "p2", "p3"]);
    expect(p).not.toBeNull();
    expect(puzzles.map((x) => x.id)).toContain(p!.id);
  });
});
