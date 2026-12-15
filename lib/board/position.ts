import type { Color, Coord, PublicPuzzle, Stone } from "@/types";

import { isLegalMove, playMove, type BoardSize, type GoBoard } from "./goRules";

/** A local, reversible board state. Nothing played here counts as an attempt. */
export type Position = {
  boardSize: BoardSize;
  board: GoBoard;
  previousBoard: GoBoard | null;
  stones: Stone[];
  toPlay: Color;
  lastMove: Stone | null;
  captured: number;
  moveNumber: number;
  numbers: Map<string, number>;
};

export function initialPosition({
  boardSize,
  stones,
  toPlay,
}: Pick<PublicPuzzle, "boardSize" | "stones" | "toPlay">): Position {
  return {
    boardSize,
    stones,
    toPlay,
    board: new Map(stones.map((s) => [`${s.x},${s.y}`, s.color])),
    previousBoard: null,
    lastMove: null,
    captured: 0,
    moveNumber: 0,
    numbers: new Map(),
  };
}

/** The picker, judge and coach must agree before accepting a move. */
export function checkMove(position: Position, coord: Coord) {
  const { board, boardSize, previousBoard, toPlay } = position;
  return isLegalMove(board, { coord, color: toPlay }, { boardSize, previousBoard });
}

export function advance(position: Position, coord: Coord) {
  const check = checkMove(position, coord);
  if (!check.legal) return check;
  const { board, boardSize, toPlay } = position;
  const after = playMove(board, { coord, color: toPlay }, { boardSize });
  const lastMove = { x: coord.x, y: coord.y, color: toPlay };
  const moveNumber = position.moveNumber + 1;
  const numbers = new Map(position.numbers);
  for (const point of after.captured) numbers.delete(`${point.x},${point.y}`);
  numbers.set(`${coord.x},${coord.y}`, moveNumber);
  const stones = after.captured.length
    ? position.stones.filter((s) => after.board.has(`${s.x},${s.y}`))
    : position.stones;
  const next: Position = {
    boardSize,
    board: after.board,
    previousBoard: board,
    stones: [...stones, lastMove],
    toPlay: toPlay === "black" ? "white" : "black",
    lastMove,
    captured: after.captured.length,
    moveNumber,
    numbers,
  };
  return { legal: true, position: next } as const;
}

/** A malformed line must never produce a partial or impossible solution diagram. */
export function replaySolution(start: Position, moves: Stone[]): Position[] {
  const frames = [start];
  for (const move of moves) {
    const current = frames[frames.length - 1];
    if (move.color !== current.toPlay) return [];
    const step = advance(current, move);
    if (!step.legal) return [];
    frames.push(step.position);
  }
  return frames;
}
