import fs from "fs";
import path from "path";

import type { Puzzle, PuzzleSummary } from "@/types";

import { applyEditorialOverride } from "./editorialOverrides";

const DATA_DIR = path.join(process.cwd(), "content/data");
const CORPUS = path.join(DATA_DIR, "classicalPuzzles.json");
type PuzzleRef = Pick<Puzzle, "id" | "difficulty">;
type PuzzleLocation = PuzzleRef & { start: number; length: number };

// Build output is immutable for the lifetime of a production instance. Never
// use an old production index in dev or during content import and validation.
function loadLocations(): Map<string, PuzzleLocation> | null {
  if (process.env.NODE_ENV !== "production") return null;
  try {
    const index = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "build/puzzle-offsets.json"), "utf8"),
    ) as { bytes: number; entries: [string, Puzzle["difficulty"], number, number][] };
    if (!index.entries.length || index.bytes !== fs.statSync(CORPUS).size) return null;
    const result = new Map<string, PuzzleLocation>();
    for (const [id, difficulty, start, length] of index.entries) {
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(length) ||
        start < 0 ||
        length <= 0 ||
        start + length > index.bytes ||
        result.has(id)
      )
        return null;
      result.set(id, { id, difficulty, start, length });
    }
    return result;
  } catch {
    // Direct next builds without the npm prebuild hook retain the old path.
    return null;
  }
}

let locations: ReturnType<typeof loadLocations> | undefined;
function getLocations() {
  if (locations === undefined) locations = loadLocations();
  return locations;
}

function readPuzzle({ id, difficulty, start, length }: PuzzleLocation): Puzzle {
  const bytes = Buffer.alloc(length);
  const fd = fs.openSync(CORPUS, "r");
  try {
    let read = 0;
    while (read < length) {
      const n = fs.readSync(fd, bytes, read, length - read, start + read);
      if (!n) throw new Error("Incomplete puzzle record");
      read += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  const puzzle = JSON.parse(bytes.toString("utf8")) as Puzzle;
  if (puzzle.id !== id || puzzle.difficulty !== difficulty)
    throw new Error("Puzzle index mismatch");
  return applyEditorialOverride(puzzle);
}

// Full-library reports and validation still need every puzzle.
// Summary-only callers (getAllSummaries) never trigger this.
let _puzzles: Puzzle[] | null = null;
function getPUZZLES(): Puzzle[] {
  if (!_puzzles) {
    _puzzles = (JSON.parse(fs.readFileSync(CORPUS, "utf-8")) as Puzzle[]).map(
      applyEditorialOverride,
    );
  }
  return _puzzles;
}

/**
 * Full puzzle array. Lazy-loaded on first access so that summary-only
 * code paths never pay the cost of reading the complete corpus.
 *
 * IMPORTANT: Do NOT use `export const PUZZLES = getPUZZLES()` — that would
 * evaluate at module load and defeat the lazy-loading optimization.
 */
export const PUZZLES = new Proxy([] as unknown as Puzzle[], {
  get(_target, prop) {
    const arr = getPUZZLES();
    const val = Reflect.get(arr, prop, arr);
    if (typeof val === "function") {
      return val.bind(arr);
    }
    return val;
  },
});

export function toPuzzleSummary(puzzle: Puzzle): PuzzleSummary {
  return {
    id: puzzle.id,
    difficulty: puzzle.difficulty,
    source: puzzle.source || puzzle.date,
    date: puzzle.date,
    prompt: puzzle.prompt,
    boardSize: puzzle.boardSize,
    tag: puzzle.tag,
  };
}

export function buildPuzzleSummaries(puzzles: Puzzle[] = getPUZZLES()): PuzzleSummary[] {
  return puzzles.map(toPuzzleSummary);
}

let _puzzleIndex: Map<string, Puzzle> | null = null;
function getPuzzleIndex(): Map<string, Puzzle> {
  if (!_puzzleIndex) {
    _puzzleIndex = new Map(getPUZZLES().map((p) => [p.id, p]));
  }
  return _puzzleIndex;
}

// Only known corpus IDs are cached. Repeated metadata/page/API lookups share
// the same object, while arbitrary misses cannot grow the cache.
const loaded = new Map<string, Puzzle>();
export function getPuzzleById(id: string): Puzzle | undefined {
  const index = getLocations();
  if (index) {
    const location = index.get(id);
    if (!location) return undefined;
    const hit = loaded.get(id);
    if (hit) return hit;
    try {
      const puzzle = readPuzzle(location);
      loaded.set(id, puzzle);
      return puzzle;
    } catch {
      locations = null;
      loaded.clear();
    }
  }
  return getPuzzleIndex().get(id);
}

let rotation: readonly PuzzleRef[] | undefined;
export function getRotationEntries(): readonly PuzzleRef[] {
  const index = getLocations();
  if (!index) return getPUZZLES();
  return (rotation ??= Array.from(index.values()));
}

/** Cached summaries loaded from the lightweight puzzleIndex.json (689KB). */
let _summaries: PuzzleSummary[] | null = null;
export function getAllSummaries(): PuzzleSummary[] {
  if (!_summaries) {
    _summaries = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, "puzzleIndex.json"), "utf-8"),
    ) as PuzzleSummary[];
  }
  return _summaries;
}
