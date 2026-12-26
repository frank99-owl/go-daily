import { expect, it } from "vitest";

import { buildReport, generateMarkdown } from "../../scripts/reportDuplicates";
import type { Puzzle } from "../../types";

const prompt = { en: "Black to play", zh: "黑先", ja: "黒先", ko: "흑선" };
const puzzle: Puzzle = {
  id: "a",
  date: "2026-04-10",
  boardSize: 19,
  toPlay: "black",
  stones: [
    { x: 2, y: 1, color: "black" },
    { x: 1, y: 2, color: "white" },
  ],
  correct: [
    { x: 3, y: 3 },
    { x: 4, y: 4 },
  ],
  difficulty: 3,
  tag: "tesuji",
  prompt,
  solutionNote: prompt,
};

it("reports competing answers and explicit refutations separately from ordinary duplicates", () => {
  const duplicate = { ...puzzle, id: "b", correct: [...puzzle.correct].reverse() };
  const conflict: Puzzle = {
    ...puzzle,
    id: "c",
    stones: [...puzzle.stones].reverse(),
    correct: [{ x: 5, y: 5 }],
    wrongBranches: [
      {
        userWrongMove: puzzle.correct[0],
        refutation: [{ x: 6, y: 6, color: "white" }],
        note: prompt,
      },
    ],
  };
  const report = buildReport([puzzle, duplicate, conflict]);
  expect(report.totalGroups).toBe(1);
  expect(report.groups[0].puzzleIds).toEqual(["a", "b"]);
  expect(report.answerConflicts).toEqual([
    { puzzleIds: ["a", "b", "c"], refutingPuzzleIds: ["c"] },
  ]);
  expect(generateMarkdown(buildReport([puzzle, conflict]))).toContain("| a, c | c |");
});

it("distinguishes the side to play and the requested goal, ignoring answer order", () => {
  const correct = [{ x: 5, y: 5 }];
  const report = buildReport([
    puzzle,
    { ...puzzle, id: "b", correct: [...puzzle.correct].reverse() },
    { ...puzzle, id: "c", correct, toPlay: "white" },
    { ...puzzle, id: "d", correct, prompt: { ...prompt, en: "Black to live" } },
  ]);
  expect(report.answerConflicts).toEqual([]);
});
