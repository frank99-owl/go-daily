import type { Coord, PuzzleSummary, PuzzleTag, Stone } from "@/types";

export const MISTAKE_REASON_IDS = [
  "missed-vital-point",
  "shape-reading",
  "liberty-counting",
  "endgame-value",
  "opening-direction",
] as const;

export type MistakeReasonId = (typeof MISTAKE_REASON_IDS)[number];
export type MistakeReasonConfidence = "high" | "medium" | "low";
export type ResultUnderstandingMode = "mistake" | "training";

export type ResultUnderstanding = {
  id: MistakeReasonId;
  mode: ResultUnderstandingMode;
  confidence: MistakeReasonConfidence;
};

export type ResultUnderstandingInput = {
  tag: PuzzleTag;
  difficulty: 1 | 2 | 3 | 4 | 5;
  boardSize: 9 | 13 | 19;
  stones: Stone[];
  correctMoves: Coord[];
  userMove: Coord | null;
  correct: boolean;
};

function distance(a: Coord, b: Coord): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function isNearEdge(coord: Coord, boardSize: number): boolean {
  return coord.x <= 2 || coord.y <= 2 || coord.x >= boardSize - 1 || coord.y >= boardSize - 1;
}

function isNearCorner(coord: Coord, boardSize: number): boolean {
  const low = coord.x <= 4 && coord.y <= 4;
  const topRight = coord.x >= boardSize - 3 && coord.y <= 4;
  const bottomLeft = coord.x <= 4 && coord.y >= boardSize - 3;
  const high = coord.x >= boardSize - 3 && coord.y >= boardSize - 3;
  return low || topRight || bottomLeft || high;
}

function firstCorrectMove(correctMoves: Coord[]): Coord | null {
  return correctMoves[0] ?? null;
}

export function inferMistakeReason(
  summary: Pick<PuzzleSummary, "tag" | "difficulty">,
): MistakeReasonId {
  switch (summary.tag) {
    case "endgame":
      return "endgame-value";
    case "opening":
      return "opening-direction";
    case "tesuji":
      return "shape-reading";
    case "life-death":
      return summary.difficulty <= 2 ? "liberty-counting" : "shape-reading";
  }
}

function topicForTag(input: ResultUnderstandingInput): ResultUnderstanding {
  const confidence =
    input.tag === "endgame" || input.tag === "opening"
      ? "high"
      : firstCorrectMove(input.correctMoves)
        ? "medium"
        : "low";
  return { id: inferMistakeReason(input), mode: "training", confidence };
}

export function getResultUnderstanding(input: ResultUnderstandingInput): ResultUnderstanding {
  if (input.correct) {
    return topicForTag(input);
  }

  const correctMove = firstCorrectMove(input.correctMoves);
  if (!input.userMove || !correctMove) {
    return { id: "shape-reading", mode: "mistake", confidence: "low" };
  }

  if (input.tag === "endgame") {
    return { id: "endgame-value", mode: "mistake", confidence: "high" };
  }

  if (input.tag === "opening") {
    return { id: "opening-direction", mode: "mistake", confidence: "high" };
  }

  const moveDistance = distance(input.userMove, correctMove);
  const nearCorrectPoint = moveDistance <= 1;
  const correctPointIsLocalUrgent =
    isNearEdge(correctMove, input.boardSize) || isNearCorner(correctMove, input.boardSize);

  if (nearCorrectPoint) {
    return {
      id: "missed-vital-point",
      mode: "mistake",
      confidence: correctPointIsLocalUrgent ? "high" : "medium",
    };
  }

  if (input.tag === "life-death") {
    return {
      id: input.difficulty <= 3 ? "liberty-counting" : "shape-reading",
      mode: "mistake",
      confidence: "medium",
    };
  }

  if (input.tag === "tesuji") {
    return { id: "shape-reading", mode: "mistake", confidence: "medium" };
  }

  return { id: "shape-reading", mode: "mistake", confidence: "low" };
}
