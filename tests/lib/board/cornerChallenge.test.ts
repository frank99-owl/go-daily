// @vitest-environment node
import { expect, it } from "vitest";

import { getPuzzleById } from "@/content/puzzles.server";
import { isLegalMove, playMove, type GoBoard } from "@/lib/board/goRules";
import { judgeMove } from "@/lib/board/judge";

it("replays the two choices and the two-eye finish shown for p-00004", () => {
  const puzzle = getPuzzleById("p-00004")!;
  const board: GoBoard = new Map(puzzle.stones.map((s) => [`${s.x},${s.y}`, s.color]));
  const a = { x: 2, y: 1 },
    b = { x: 4, y: 1 };
  expect(puzzle.toPlay).toBe("black");
  expect(judgeMove(puzzle, a)).toBe(false);
  expect(judgeMove(puzzle, b)).toBe(true);
  const one = playMove(board, { color: "black", coord: a });
  expect(one.captured).toEqual([{ x: 1, y: 1 }]);
  expect(isLegalMove(one.board, { color: "white", coord: b }).legal).toBe(true);
  const first = playMove(board, { color: "black", coord: b });
  expect(first.captured).toHaveLength(0);
  expect(isLegalMove(first.board, { color: "white", coord: a })).toEqual({
    legal: false,
    reason: "suicide",
  });
  const reply = { color: "white", coord: { x: 1, y: 3 } } as const;
  expect(isLegalMove(first.board, reply).legal).toBe(true);
  const response = playMove(first.board, reply);
  const finish = playMove(response.board, { color: "black", coord: a });
  expect(finish.captured).toHaveLength(2);
  for (const x of [1, 3]) {
    expect(isLegalMove(finish.board, { color: "white", coord: { x, y: 1 } })).toEqual({
      legal: false,
      reason: "suicide",
    });
  }
});
