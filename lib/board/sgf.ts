import type { Coord } from "@/types";

export type Move = { color: "black" | "white"; coord: Coord };

// SGF-ish coord "eb" → { x: 5, y: 2 }  (a=1, b=2, ..., s=19, 1-based)
function sgfToCoord(s: string): Coord {
  return { x: s.charCodeAt(0) - 96, y: s.charCodeAt(1) - 96 };
}

/**
 * Parse the first game's main line. The demo represents board points only,
 * so passes and coordinates beyond 19x19 are omitted.
 */
export function parseSgfMoves(sgf: string): Move[] {
  const moves: Move[] = [];
  // Consume whole property values (including escaped brackets) so comments
  // cannot introduce moves or prematurely close a variation.
  const token = /\)|([A-Z]*)\s*\[((?:\\[\s\S]|[^\]\\])*)\]/g;
  for (const [text, property, point] of sgf.matchAll(token)) {
    // The first closing parenthesis ends the first path through the game tree.
    if (text === ")") break;
    if (property !== "B" && property !== "W") continue;
    if (!/^[a-s]{2}$/.test(point)) continue;
    moves.push({ color: property === "B" ? "black" : "white", coord: sgfToCoord(point) });
  }
  return moves;
}
