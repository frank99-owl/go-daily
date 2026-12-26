/**
 * Duplicate puzzle report - identifies puzzles with identical board positions.
 *
 * Run via:  npx tsx scripts/reportDuplicates.ts
 *
 * Output:
 *   reports/duplicates/latest.json  - machine-readable detail
 *   reports/duplicates/latest.md    - human-readable summary
 */

import fs from "fs";
import path from "path";

import { PUZZLES } from "../content/puzzles.server";
import type { Coord, Puzzle, Stone } from "../types";

const OUTPUT_DIR = path.join(process.cwd(), "reports/duplicates");
const JSON_PATH = path.join(OUTPUT_DIR, "latest.json");
const MD_PATH = path.join(OUTPUT_DIR, "latest.md");

interface DuplicateGroup {
  canonicalKey: string;
  puzzleIds: string[];
  boardSize: number;
  toPlay: string;
  stoneCount: number;
  correctMoves: string;
  sameTag: boolean;
  sameDifficulty: boolean;
  sameSource: boolean;
  samePrompt: boolean;
  sameSolutionNote: boolean;
  tags: string[];
  difficulties: number[];
  sources: string[];
}

interface DuplicateReport {
  generatedAt: string;
  totalPuzzles: number;
  totalGroups: number;
  totalDuplicatePuzzles: number;
  groups: DuplicateGroup[];
  answerConflicts: { puzzleIds: string[]; refutingPuzzleIds: string[] }[];
}

function coordKey(c: Coord): string {
  return `${c.x},${c.y}`;
}

function sortCoords(coords: Coord[]): string {
  return coords.map(coordKey).sort().join("|");
}

function sortStones(stones: Stone[]): string {
  return stones
    .map((s) => `${s.x},${s.y},${s.color}`)
    .sort()
    .join("|");
}

function groupByKey(groups: Map<string, Puzzle[]>, key: string, puzzle: Puzzle) {
  const group = groups.get(key);
  if (group) group.push(puzzle);
  else groups.set(key, [puzzle]);
}

function allSame(values: string[]): boolean {
  return new Set(values).size === 1;
}

export function buildReport(library: Puzzle[] = PUZZLES): DuplicateReport {
  const buckets = new Map<string, Puzzle[]>();
  const questions = new Map<string, Puzzle[]>();

  for (const puzzle of library) {
    const position = [puzzle.boardSize, puzzle.toPlay, sortStones(puzzle.stones)].join("::");
    // Keep existing duplicate counts comparable. Check for disagreements
    // separately, grouping by the question the player sees before submitting.
    groupByKey(buckets, `${position}::${sortCoords(puzzle.correct)}`, puzzle);
    const { en, zh, ja, ko } = puzzle.prompt;
    groupByKey(questions, JSON.stringify([position, en, zh, ja, ko]), puzzle);
  }

  const answerConflicts: DuplicateReport["answerConflicts"] = [];
  for (const group of questions.values()) {
    if (group.length < 2 || allSame(group.map((p) => sortCoords(p.correct)))) continue;
    const accepted = new Set(group.flatMap((p) => p.correct.map(coordKey)));
    answerConflicts.push({
      puzzleIds: group.map((p) => p.id),
      refutingPuzzleIds: group
        .filter((p) => p.wrongBranches?.some((b) => accepted.has(coordKey(b.userWrongMove))))
        .map((p) => p.id),
    });
  }

  const groups: DuplicateGroup[] = [];

  for (const [key, puzzles] of buckets) {
    if (puzzles.length < 2) continue;

    groups.push({
      canonicalKey: key,
      puzzleIds: puzzles.map((p) => p.id),
      boardSize: puzzles[0].boardSize,
      toPlay: puzzles[0].toPlay,
      stoneCount: (puzzles[0].stones ?? []).length,
      correctMoves: sortCoords(puzzles[0].correct ?? []),
      sameTag: allSame(puzzles.map((p) => p.tag)),
      sameDifficulty: allSame(puzzles.map((p) => String(p.difficulty))),
      sameSource: allSame(puzzles.map((p) => p.source ?? "")),
      samePrompt: allSame(puzzles.map((p) => JSON.stringify(p.prompt ?? {}))),
      sameSolutionNote: allSame(puzzles.map((p) => JSON.stringify(p.solutionNote ?? {}))),
      tags: [...new Set(puzzles.map((p) => p.tag))],
      difficulties: [...new Set(puzzles.map((p) => p.difficulty))].sort(),
      sources: [...new Set(puzzles.map((p) => p.source ?? "(none)"))],
    });
  }

  groups.sort(
    (a, b) =>
      b.puzzleIds.length - a.puzzleIds.length || a.canonicalKey.localeCompare(b.canonicalKey),
  );

  return {
    generatedAt: new Date().toISOString(),
    totalPuzzles: library.length,
    totalGroups: groups.length,
    totalDuplicatePuzzles: groups.reduce((sum, g) => sum + g.puzzleIds.length, 0),
    groups,
    answerConflicts,
  };
}

export function generateMarkdown(report: DuplicateReport): string {
  const exactDuplicates = report.groups.filter(
    (g) => g.sameTag && g.sameDifficulty && g.sameSource && g.samePrompt && g.sameSolutionNote,
  );
  const partialDuplicates = report.groups.filter(
    (g) => !(g.sameTag && g.sameDifficulty && g.sameSource && g.samePrompt && g.sameSolutionNote),
  );

  const lines = [
    `# Duplicate Puzzle Report`,
    ``,
    `## Summary`,
    `- **Generated At:** ${report.generatedAt}`,
    `- **Total Puzzles:** ${report.totalPuzzles}`,
    `- **Duplicate Groups:** ${report.totalGroups}`,
    `- **Puzzles in Duplicate Groups:** ${report.totalDuplicatePuzzles}`,
    `- **Exact Duplicates (same everything):** ${exactDuplicates.length} groups`,
    `- **Partial Duplicates (same position, differ elsewhere):** ${partialDuplicates.length} groups`,
    `- **Conflicting answers to the same question:** ${report.answerConflicts.length} groups`,
    ``,
  ];

  if (report.answerConflicts.length) {
    lines.push(
      "## Answers requiring editorial review",
      "",
      "These puzzles share the same position, player to move and prompt in all four languages. Check the source before changing any answers.",
      "",
      "| Puzzle IDs | Puzzles refuting a move accepted in the group |",
      "| --- | --- |",
    );
    for (const group of report.answerConflicts) {
      lines.push(
        `| ${group.puzzleIds.join(", ")} | ${group.refutingPuzzleIds.join(", ") || "—"} |`,
      );
    }
    lines.push("");
  }

  if (exactDuplicates.length > 0) {
    lines.push(`## Exact Duplicates`);
    lines.push(``);
    lines.push(
      `These puzzles share the same board position, tag, difficulty, source, prompt, and solutionNote.`,
    );
    lines.push(``);
    lines.push(`| # | Puzzle IDs | Board | To Play | Tag | Difficulty |`);
    lines.push(`|---|-----------|-------|---------|-----|------------|`);
    for (let i = 0; i < exactDuplicates.length; i++) {
      const g = exactDuplicates[i];
      lines.push(
        `| ${i + 1} | ${g.puzzleIds.join(", ")} | ${g.boardSize}x${g.boardSize} | ${g.toPlay} | ${g.tags[0]} | ${g.difficulties[0]} |`,
      );
    }
    lines.push(``);
  }

  if (partialDuplicates.length > 0) {
    lines.push(`## Partial Duplicates`);
    lines.push(``);
    lines.push(
      `These puzzles share the same board position but differ in tag, difficulty, source, prompt, or solutionNote.`,
    );
    lines.push(``);
    lines.push(
      `| # | Puzzle IDs | Board | To Play | Same Tag | Same Diff | Same Source | Same Prompt | Same Note |`,
    );
    lines.push(
      `|---|-----------|-------|---------|----------|-----------|-------------|-------------|-----------|`,
    );
    for (let i = 0; i < partialDuplicates.length; i++) {
      const g = partialDuplicates[i];
      lines.push(
        `| ${i + 1} | ${g.puzzleIds.join(", ")} | ${g.boardSize}x${g.boardSize} | ${g.toPlay} | ${g.sameTag ? "yes" : "no"} | ${g.sameDifficulty ? "yes" : "no"} | ${g.sameSource ? "yes" : "no"} | ${g.samePrompt ? "yes" : "no"} | ${g.sameSolutionNote ? "yes" : "no"} |`,
      );
    }
    lines.push(``);
  }

  if (report.groups.length === 0 && report.answerConflicts.length === 0) {
    lines.push(`## No Duplicates Found`);
    lines.push(``);
    lines.push("No matching position and answer pairs were repeated.");
    lines.push(``);
  }

  return lines.join("\n");
}

if (require.main === module) {
  const report = buildReport();

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(JSON_PATH, `${JSON.stringify(report, null, 2)}\n`, "utf-8");
  fs.writeFileSync(MD_PATH, `${generateMarkdown(report)}\n`, "utf-8");

  console.log(generateMarkdown(report));
  console.log(`\n[SUCCESS] Duplicate report generated.`);
  console.log(`- JSON Detail: ${JSON_PATH}`);
  console.log(`- Markdown Summary: ${MD_PATH}`);
}
