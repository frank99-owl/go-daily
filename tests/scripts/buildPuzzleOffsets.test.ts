// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { puzzleOffsets } from "@/scripts/buildPuzzleOffsets";

const corpus = path.join(process.cwd(), "content/data/classicalPuzzles.json");
const offsetsFile = path.join(process.cwd(), "build/puzzle-offsets.json");
const offsets = puzzleOffsets(fs.readFileSync(corpus));

async function productionReader(index: unknown = offsets) {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "production");
  const read = fs.readFileSync;
  const files = vi.spyOn(fs, "readFileSync").mockImplementation((file, options) => {
    if (file === offsetsFile) {
      if (index === null) throw new Error("no prebuild");
      return JSON.stringify(index);
    }
    return read(file, options);
  });
  const library = await import("@/content/puzzles.server");
  const wholeReads = () => files.mock.calls.filter(([file]) => file === corpus).length;
  return { ...library, wholeReads };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("server puzzle lookup", () => {
  it("keeps UTF-8 offsets across nested records, escaped quotes, braces and CRLF", () => {
    const data = [
      { id: "first", difficulty: 1, text: '围棋 \\" } {', nested: [{ ko: "바둑" }] },
      { id: "second", difficulty: 3, text: "白番" },
    ];
    for (const json of [
      JSON.stringify(data),
      JSON.stringify(data, null, 2).replace(/\n/g, "\r\n"),
    ]) {
      const source = Buffer.from(json);
      const index = puzzleOffsets(source);
      expect(index.bytes).toBe(source.length);
      expect(
        index.entries.map(([, , start, size]) =>
          JSON.parse(source.toString("utf8", start, start + size)),
        ),
      ).toEqual(data);
      expect(JSON.stringify(index)).not.toContain("围棋");
    }
    expect(() => puzzleOffsets(Buffer.from(JSON.stringify([data[0], data[0]])))).toThrow();
  });

  it("matches all canonical records including editorial overrides without a bulk read", async () => {
    const { getPuzzleById, getRotationEntries, PUZZLES, wholeReads } = await productionReader();
    const list = getRotationEntries();
    expect(getPuzzleById("p-99999")).toBeUndefined();
    expect(getPuzzleById("__proto__")).toBeUndefined();
    const indexed = list.map((p) => getPuzzleById(p.id));
    expect(getPuzzleById(list[0].id)).toBe(indexed[0]);
    expect(wholeReads()).toBe(0);
    expect(PUZZLES.length).toBe(indexed.length);
    expect(
      PUZZLES.every(
        (p, i) => isDeepStrictEqual(p, indexed[i]) && p.difficulty === list[i].difficulty,
      ),
    ).toBe(true);
    expect(wholeReads()).toBe(1);
  });

  it("keeps the original rotation and per-level pools for different viewers", async () => {
    const { getPuzzleForDate: previous } = await import("@/lib/puzzle/puzzleOfTheDay");
    const cases = [undefined, "beginner", "intermediate", "advanced"] as const;
    const selections = async (pick: typeof previous) =>
      Promise.all(
        cases.flatMap((level) =>
          ["2026-04-17", "2026-04-18", "2035-07-16"].flatMap((date) =>
            [undefined, "device:test", "user:other"].map(
              async (viewerKey) => (await pick(date, { level, viewerKey })).id,
            ),
          ),
        ),
      );
    const expected = await selections(previous);
    const { wholeReads } = await productionReader();
    const { getPuzzleForDate } = await import("@/lib/puzzle/puzzleOfTheDay");
    expect(await selections(getPuzzleForDate)).toEqual(expected);
    expect(wholeReads()).toBe(0);
  });

  it.each(["absent", "different size", "wrong record", "invalid range"])(
    "falls back if the lookup is %s",
    async (reason) => {
      const copy = structuredClone(offsets);
      const first = copy.entries[0];
      if (reason === "different size") copy.bytes++;
      if (reason === "wrong record") {
        first[2] = copy.entries[1][2];
        first[3] = copy.entries[1][3];
      }
      if (reason === "invalid range") first[2] = -1;
      const { getPuzzleById, wholeReads } = await productionReader(
        reason === "absent" ? null : copy,
      );
      expect(getPuzzleById(first[0])?.id).toBe(first[0]);
      expect(wholeReads()).toBe(1);
    },
  );
});
