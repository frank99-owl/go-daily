// @vitest-environment node
import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { GET } from "@/app/[locale]/puzzles/[id]/preview.png/route";
import { getPuzzleById } from "@/content/puzzles.server";
import { puzzlePreview } from "@/lib/puzzle/puzzlePreview";

async function diagram(id: string, locale = "en", query = "") {
  return GET(new Request(`https://go-daily.app/${locale}/puzzles/${id}/preview.png${query}`), {
    params: Promise.resolve({ id, locale }),
  });
}

describe("puzzle link previews", () => {
  it("renders a real social PNG of the starting diagram, independent of a visitor's query or answers", async () => {
    const puzzle = getPuzzleById("p-00003")!;
    const response = await diagram(puzzle.id, "en", "?via=youtube&result=wrong");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(await sharp(bytes).metadata()).toMatchObject({
      format: "png",
      width: 1200,
      height: 630,
    });
    const publicDiagram = {
      boardSize: puzzle.boardSize,
      stones: puzzle.stones,
      prompt: puzzle.prompt,
    };
    const plain = Buffer.from(await (await puzzlePreview(publicDiagram)).arrayBuffer());
    expect(bytes.equals(plain)).toBe(true);
    const other = Buffer.from(await (await diagram("p-00004", "ja")).arrayBuffer());
    expect(bytes.equals(other)).toBe(false);
  });

  it("rejects unknown puzzles and languages", async () => {
    expect((await diagram("absent")).status).toBe(404);
    expect((await diagram("p-00003", "unknown")).status).toBe(404);
  });
});
