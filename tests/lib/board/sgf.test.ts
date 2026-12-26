import { describe, it, expect } from "vitest";

import { LEE_ALPHAGO_G4_META, LEE_ALPHAGO_G4_SGF } from "@/content/games/leeAlphagoG4";
import { parseSgfMoves } from "@/lib/board/sgf";

describe("parseSgfMoves", () => {
  it("matches the home replay counter and its highlighted move", () => {
    const moves = parseSgfMoves(LEE_ALPHAGO_G4_SGF);
    expect(moves).toHaveLength(LEE_ALPHAGO_G4_META.totalMoves);
    expect(moves[LEE_ALPHAGO_G4_META.godMoveNumber - 1]).toEqual({
      color: "white",
      coord: { x: 11, y: 9 },
    });
  });

  it("returns empty for empty string", () => {
    expect(parseSgfMoves("")).toHaveLength(0);
  });
  it("parses a single black move", () => {
    const moves = parseSgfMoves(";B[dd]");
    expect(moves).toHaveLength(1);
    expect(moves[0]).toEqual({ color: "black", coord: { x: 4, y: 4 } });
  });
  it("parses a single white move", () => {
    const moves = parseSgfMoves(";W[qq]");
    expect(moves).toHaveLength(1);
    expect(moves[0]).toEqual({ color: "white", coord: { x: 17, y: 17 } });
  });
  it("parses multiple moves", () => {
    const sgf = ";B[dd];W[qq];B[pd];W[dp]";
    const moves = parseSgfMoves(sgf);
    expect(moves).toHaveLength(4);
    expect(moves[2]).toEqual({ color: "black", coord: { x: 16, y: 4 } });
  });
  it("follows the first variation without playing a sibling on top of it", () => {
    const sgf = "(;B[dd]C[comment];W[qq](;B[pd])(;B[pp]))";
    const moves = parseSgfMoves(sgf);
    expect(moves).toHaveLength(3);
    expect(moves[2]).toEqual({ color: "black", coord: { x: 16, y: 4 } });
  });
  it("skips comment text, setup stones and later games when following nested variations", () => {
    const sgf =
      "(;AB[aa][bb]C[) ;B[aa\\] ignored]B[cc];W [dd](;B[ee](;W[ff])(;W[gg]))(;B[hh]))(;B[ii])";
    expect(parseSgfMoves(sgf)).toEqual([
      { color: "black", coord: { x: 3, y: 3 } },
      { color: "white", coord: { x: 4, y: 4 } },
      { color: "black", coord: { x: 5, y: 5 } },
      { color: "white", coord: { x: 6, y: 6 } },
    ]);
  });
  it("omits passes and points outside the supported 19-line board", () => {
    expect(parseSgfMoves("(;B[];W[tt];B[zz];W[ss])")).toEqual([
      { color: "white", coord: { x: 19, y: 19 } },
    ]);
  });
  it("handles aa as origin (1,1)", () => {
    const moves = parseSgfMoves(";B[aa]");
    expect(moves[0].coord).toEqual({ x: 1, y: 1 });
  });
});
