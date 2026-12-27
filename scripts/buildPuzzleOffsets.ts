import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { Puzzle } from "../types";

// The validated corpus is an array of objects. Count UTF-8 bytes, not JS
// characters. Ignore braces in escaped strings and preserve the source order.
export function puzzleOffsets(source: Buffer) {
  const entries: [string, number, number, number][] = [];
  let quoted = false;
  let depth = 0;
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    const byte = source[i];
    if (quoted && byte === 92) {
      i++;
    } else if (byte === 34) {
      quoted = !quoted;
    } else if (!quoted && byte === 123) {
      if (depth++ === 0) start = i;
    } else if (!quoted && byte === 125 && --depth === 0) {
      const { id, difficulty } = JSON.parse(source.toString("utf8", start, i + 1)) as Puzzle;
      entries.push([id, difficulty, start, i + 1 - start]);
    }
  }
  const puzzles = JSON.parse(source.toString("utf8")) as Puzzle[];
  if (
    entries.length !== puzzles.length ||
    new Set(entries.map(([id]) => id)).size !== entries.length ||
    puzzles.some((p, i) => !p.id || p.id !== entries[i][0] || p.difficulty !== entries[i][1])
  ) {
    throw new Error("Puzzle offsets do not match the validated corpus");
  }
  return { bytes: source.length, entries };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = puzzleOffsets(readFileSync("content/data/classicalPuzzles.json"));
  mkdirSync("build", { recursive: true });
  writeFileSync(path.join("build", "puzzle-offsets.json"), JSON.stringify(index));
  console.log(`Indexed ${index.entries.length} puzzle byte ranges`);
}
