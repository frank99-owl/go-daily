// @vitest-environment node
import { describe, expect, it } from "vitest";

import { getPuzzleById, PUZZLES } from "@/content/puzzles.server";
import { computeCrop } from "@/lib/board/board";
import { advance, initialPosition, replaySolution, type Position } from "@/lib/board/position";
import type { Coord } from "@/types";

function play(from: Position, coord: Coord) {
  const step = advance(from, coord);
  if (!step.legal) throw new Error(step.reason);
  return step.position;
}

describe("puzzle study positions", () => {
  it("lets the reader find White's capture in the film without altering the submitted position", () => {
    const original = initialPosition(getPuzzleById("p-00003")!);
    const attempt = play(original, { x: 2, y: 1 });
    const answer = play(attempt, { x: 5, y: 2 });
    expect(answer.stones).not.toContainEqual({ x: 5, y: 1, color: "black" });
    expect(answer.captured).toBe(1);
    expect(answer.numbers.get("5,2")).toBe(2);
    expect(answer.toPlay).toBe("black");
    expect(attempt.board.get("5,1")).toBe("black");
    expect(attempt.numbers.size).toBe(1);
    expect(original.numbers.size).toBe(0);
    expect(play(original, { x: 5, y: 2 }).captured).toBe(0);
  });

  it("blocks immediate recapture, allows reuse after an exchange and removes captured move labels", () => {
    const start = initialPosition({
      boardSize: 9,
      toPlay: "black",
      stones: [
        { x: 5, y: 5, color: "white" },
        { x: 4, y: 5, color: "black" },
        { x: 6, y: 5, color: "black" },
        { x: 5, y: 6, color: "black" },
        { x: 4, y: 4, color: "white" },
        { x: 6, y: 4, color: "white" },
        { x: 5, y: 3, color: "white" },
      ],
    });
    const first = play(start, { x: 5, y: 4 });
    expect(advance(first, { x: 5, y: 5 })).toEqual({ legal: false, reason: "ko" });
    const swap = play(play(first, { x: 8, y: 8 }), { x: 8, y: 9 });
    const recapture = play(swap, { x: 5, y: 5 });
    expect(recapture.numbers.has("5,4")).toBe(false);
    expect(recapture.numbers.get("5,5")).toBe(4);
    expect(recapture.stones.filter((s) => s.x === 5 && s.y === 5)).toHaveLength(1);
  });

  it("rejects bad turns, occupied points and suicide on the actual board edge", () => {
    const start = initialPosition({
      boardSize: 9,
      toPlay: "black",
      stones: [
        { x: 8, y: 9, color: "white" },
        { x: 9, y: 8, color: "white" },
      ],
    });
    expect(advance(start, { x: 9, y: 9 })).toEqual({ legal: false, reason: "suicide" });
    expect(replaySolution(start, [{ x: 3, y: 3, color: "white" }])).toEqual([]);
    expect(
      replaySolution(start, [
        { x: 3, y: 3, color: "black" },
        { x: 3, y: 3, color: "white" },
      ]),
    ).toEqual([]);
    expect(advance(start, { x: 10, y: 9 })).toMatchObject({ legal: false });
  });

  it("keeps every accepted answer in the spoiler-free crop and replays the published diagrams", () => {
    const violations: string[] = [];
    for (const puzzle of PUZZLES) {
      const win = computeCrop(puzzle.boardSize, puzzle.stones);
      const start = initialPosition(puzzle);
      if (
        win.xMax - win.xMin !== win.yMax - win.yMin ||
        [...puzzle.stones, ...puzzle.correct].some(
          ({ x, y }) => x < win.xMin || x > win.xMax || y < win.yMin || y > win.yMax,
        )
      )
        violations.push(puzzle.id);
      const moves = puzzle.solutionSequence ?? [];
      if (replaySolution(start, moves).length !== moves.length + 1) violations.push(puzzle.id);
      for (const branch of puzzle.wrongBranches ?? []) {
        const line = [{ ...branch.userWrongMove, color: puzzle.toPlay }, ...branch.refutation];
        if (replaySolution(start, line).length !== line.length + 1) violations.push(puzzle.id);
      }
    }
    expect(violations).toEqual([]);
  });
});
