import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { ImageResponse } from "next/og";

import { computeCrop, fullWindow, starPoints } from "@/lib/board/board";
import type { PublicPuzzle } from "@/types";

type Diagram = Pick<PublicPuzzle, "boardSize" | "stones" | "prompt">;

// The regular weight of the site's Playfair Display, converted to WOFF
// because the image renderer cannot read the front end's WOFF2. See Diagram-OFL.txt.
const side = 474;

function DiagramBoard({ boardSize, stones }: Pick<Diagram, "boardSize" | "stones">) {
  const { xMin, xMax, yMin, yMax } =
    boardSize === 19 ? computeCrop(boardSize, stones) : fullWindow(boardSize);
  const count = xMax - xMin + 1;
  const margin = Math.max(side * 0.06, side / (2 * count));
  const step = (side - 2 * margin) / (count - 1);
  const left = xMin === 1 ? margin : 0;
  const right = xMax === boardSize ? margin : 0;
  const top = yMin === 1 ? margin : 0;
  const bottom = yMax === boardSize ? margin : 0;
  const indices = Array.from({ length: count }, (_, i) => margin + i * step);
  const diameter = step * 0.92;
  const line = "rgba(0,242,255,0.28)";
  return (
    <div
      style={{
        position: "relative",
        display: "flex",
        width: side,
        height: side,
        background: "#1f1611",
        overflow: "hidden",
      }}
    >
      {indices.map((x, i) => (
        <div
          key={`x${i}`}
          style={{ position: "absolute", top, bottom, left: x - 0.5, width: 1, background: line }}
        />
      ))}
      {indices.map((y, i) => (
        <div
          key={`y${i}`}
          style={{ position: "absolute", left, right, top: y - 0.5, height: 1, background: line }}
        />
      ))}
      {starPoints(boardSize)
        .filter((s) => s.x >= xMin && s.x <= xMax && s.y >= yMin && s.y <= yMax)
        .map(({ x, y }) => (
          <div
            key={`star${x}:${y}`}
            style={{
              position: "absolute",
              left: indices[x - xMin] - 4,
              top: indices[y - yMin] - 4,
              width: 8,
              height: 8,
              borderRadius: 8,
              background: "rgba(0,242,255,0.5)",
            }}
          />
        ))}
      {stones.map(({ x, y, color }) => (
        <div
          key={`${x}:${y}`}
          style={{
            position: "absolute",
            left: indices[x - xMin] - diameter / 2,
            top: indices[y - yMin] - diameter / 2,
            width: diameter,
            height: diameter,
            borderRadius: diameter,
            border: color === "black" ? "none" : "1px solid #6b665d",
            background:
              color === "black"
                ? "radial-gradient(circle at 32% 24%, #3a3938, #060606 74%)"
                : "radial-gradient(circle at 32% 24%, #ffffff, #d5cfc5 84%)",
          }}
        />
      ))}
    </div>
  );
}

// Match ShareCard: a black ground, the wordmark and an unsolved position.
// Keep the browser and crawler on the same initial diagram, without verdicts.
export async function puzzlePreview(puzzle: Diagram) {
  const font = await readFile(join(process.cwd(), "lib/puzzle/Diagram.woff"));
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        position: "relative",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        paddingTop: 52,
        background: "#000",
        color: "#edeae2",
        fontFamily: "Go Daily Diagram",
      }}
    >
      <div style={{ display: "flex", position: "absolute", top: 50, left: 58, fontSize: 25 }}>
        GO-DAILY
      </div>
      <DiagramBoard boardSize={puzzle.boardSize} stones={puzzle.stones} />
      <div style={{ display: "flex", marginTop: 24, fontSize: 38 }}>{puzzle.prompt.en}</div>
    </div>,
    {
      width: 1200,
      height: 630,
      fonts: [{ name: "Go Daily Diagram", data: font, weight: 400, style: "normal" }],
    },
  );
}
