import type { Coord, Stone } from "@/types";

export type BoardWindow = { xMin: number; xMax: number; yMin: number; yMax: number };

export function coordEquals(a: Coord, b: Coord): boolean {
  return a.x === b.x && a.y === b.y;
}

export function isInBounds(c: Coord, size: number): boolean {
  return c.x >= 1 && c.x <= size && c.y >= 1 && c.y <= size;
}

export function isOccupied(stones: Stone[], c: Coord): boolean;
export function isOccupied(stoneSet: Set<string>, c: Coord): boolean;
export function isOccupied(stonesOrSet: Stone[] | Set<string>, c: Coord): boolean {
  const key = `${c.x},${c.y}`;
  if (stonesOrSet instanceof Set) return stonesOrSet.has(key);
  return stonesOrSet.some((s) => coordEquals(s, c));
}

/** Build a position-key Set for O(1) occupancy checks. */
export function buildStoneSet(stones: Stone[]): Set<string> {
  return new Set(stones.map((s) => `${s.x},${s.y}`));
}

export function fullWindow(size: number): BoardWindow {
  return { xMin: 1, xMax: size, yMin: 1, yMax: size };
}

// Standard star-point positions for 9 / 13 / 19 boards (1-based coordinates).
export function starPoints(size: 9 | 13 | 19): Coord[] {
  if (size === 9) {
    return [
      { x: 3, y: 3 },
      { x: 7, y: 3 },
      { x: 5, y: 5 },
      { x: 3, y: 7 },
      { x: 7, y: 7 },
    ];
  }
  if (size === 13) {
    return [
      { x: 4, y: 4 },
      { x: 10, y: 4 },
      { x: 7, y: 7 },
      { x: 4, y: 10 },
      { x: 10, y: 10 },
    ];
  }
  return [
    { x: 4, y: 4 },
    { x: 10, y: 4 },
    { x: 16, y: 4 },
    { x: 4, y: 10 },
    { x: 10, y: 10 },
    { x: 16, y: 10 },
    { x: 4, y: 16 },
    { x: 10, y: 16 },
    { x: 16, y: 16 },
  ];
}

const CROP_PAD = 2;

/** Compute bounding box of stones + padding, kept square and inside the one-based board. */
export function computeCrop(size: number, stones: readonly Coord[]): BoardWindow {
  if (stones.length === 0) return fullWindow(size);

  let xMin = size,
    xMax = 0,
    yMin = size,
    yMax = 0;
  for (const s of stones) {
    if (s.x < xMin) xMin = s.x;
    if (s.x > xMax) xMax = s.x;
    if (s.y < yMin) yMin = s.y;
    if (s.y > yMax) yMax = s.y;
  }

  xMin = Math.max(1, xMin - CROP_PAD);
  yMin = Math.max(1, yMin - CROP_PAD);
  xMax = Math.min(size, xMax + CROP_PAD);
  yMax = Math.min(size, yMax + CROP_PAD);

  const w = xMax - xMin + 1;
  const h = yMax - yMin + 1;
  const dim = Math.max(w, h);

  if (w < dim) {
    const extra = dim - w;
    if (xMin === 1) xMax = Math.min(size, xMax + extra);
    else xMin = Math.max(1, xMin - extra);
    if (xMax - xMin + 1 < dim) xMax = Math.min(size, xMin + dim - 1);
  }
  if (h < dim) {
    const extra = dim - h;
    if (yMin === 1) yMax = Math.min(size, yMax + extra);
    else yMin = Math.max(1, yMin - extra);
    if (yMax - yMin + 1 < dim) yMax = Math.min(size, yMin + dim - 1);
  }

  return { xMin, xMax, yMin, yMax };
}
