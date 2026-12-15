// @vitest-environment node
import { describe, expect, it } from "vitest";

import { POST as submit } from "@/app/api/puzzle/attempt/route";
import { POST as reveal } from "@/app/api/puzzle/reveal/route";
import { getPuzzleById } from "@/content/puzzles.server";
import { toPublicPuzzle } from "@/lib/puzzle/publicPuzzle";
import { createRevealToken } from "@/lib/puzzle/revealToken";
import type { Coord } from "@/types";

let counter = 0;
function request(body: unknown) {
  return new Request("http://localhost/api/puzzle", {
    method: "POST",
    headers: {
      origin: "http://localhost",
      "content-type": "application/json",
      "x-forwarded-for": `10.20.1.${++counter}`,
    },
    body: JSON.stringify(body),
  });
}

async function review(puzzleId: string, userMove: Coord) {
  const response = await submit(request({ puzzleId, userMove }));
  expect(response.status).toBe(200);
  const data = await response.json();
  expect(data).not.toHaveProperty("reply");
  expect(data).not.toHaveProperty("correctMoves");
  const result = await reveal(
    request({ puzzleId, revealToken: data.revealToken, userMove: { x: 2, y: 1 } }),
  );
  expect(result.status).toBe(200);
  return result.json();
}

describe("move-specific reply", () => {
  it("returns only the first reply to the signed mistake on an approved puzzle", async () => {
    const puzzle = getPuzzleById("p-00004")!;
    expect(toPublicPuzzle(puzzle)).not.toHaveProperty("wrongBranches");
    const result = await review(puzzle.id, { x: 2, y: 1 });
    expect(result.reply).toEqual({ from: { x: 2, y: 1 }, move: { x: 4, y: 1, color: "white" } });
    expect(result).not.toHaveProperty("wrongBranches");
  });
  it("never substitutes a different move, a correct move or a quarantined line", async () => {
    for (const [id, move] of [
      ["p-00004", { x: 10, y: 10 }],
      ["p-00004", { x: 4, y: 1 }],
      ["p-00003", { x: 2, y: 1 }],
    ] as const) {
      expect(await review(id, move)).not.toHaveProperty("reply");
    }
  });
  it("keeps pre-upgrade tokens valid for solutions only", async () => {
    const puzzleId = "p-00004";
    const response = await reveal(
      request({ puzzleId, revealToken: createRevealToken({ puzzleId }), userMove: { x: 2, y: 1 } }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).not.toHaveProperty("reply");
  });
});
