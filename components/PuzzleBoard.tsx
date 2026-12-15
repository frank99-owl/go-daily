"use client";

import { useMemo, useState, type ComponentProps, type ReactNode } from "react";

import { computeCrop } from "@/lib/board/board";
import { useLocale } from "@/lib/i18n/i18n";
import type { PublicPuzzle } from "@/types";

import { GoBoard } from "./GoBoard";

type Props = Omit<ComponentProps<typeof GoBoard>, "size" | "view" | "boardStyle"> & {
  puzzle: PublicPuzzle;
  status: ReactNode;
  keyboardHint?: string;
};

/** Zoom changes only the drawing and hit-testing window, never the board used for play. */
export function PuzzleBoard({ puzzle, status, keyboardHint, ...props }: Props) {
  const { t } = useLocale();
  const [zoomed, setZoomed] = useState(false);
  const crop = useMemo(() => computeCrop(puzzle.boardSize, puzzle.stones), [puzzle]);
  const canZoom = puzzle.boardSize === 19 && crop.xMax - crop.xMin < puzzle.boardSize - 1;
  // A move, a continuation, or a revealed answer can be outside the opening diagram.
  // Do not use solution data to compute the initial crop.
  const visible = [...props.stones, ...(props.highlight ?? [])];
  if (props.userMove) visible.push(props.userMove);
  const fits = visible.every(
    (p) => p.x >= crop.xMin && p.x <= crop.xMax && p.y >= crop.yMin && p.y <= crop.yMax,
  );
  const focused = canZoom && zoomed && fits;
  const origin = focused ? `(${crop.xMin},${crop.yMin})` : "(1,1)";
  const label = t.board.label.replaceAll("{{size}}", String(puzzle.boardSize));
  return (
    <>
      <div className="mx-auto w-full max-w-[520px]">
        <GoBoard
          label={label}
          {...props}
          size={puzzle.boardSize}
          boardStyle="dark"
          view={focused ? crop : undefined}
        />
      </div>
      <div className="flex flex-col gap-2 text-center text-sm text-white/45">
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <span role="status" aria-atomic="true">
            {status ?? t.home.boardCoordinateHint.replace("{{coord}}", origin)}
          </span>
          {canZoom && fits && (
            <button
              type="button"
              className="-my-3 px-1 py-3 text-white/65 underline decoration-white/25 underline-offset-4 hover:text-white"
              onClick={() => setZoomed(!zoomed)}
            >
              {focused ? t.board.full : t.board.zoom}
            </button>
          )}
        </div>
        {keyboardHint && <p className="hidden md:block">{keyboardHint}</p>}
      </div>
    </>
  );
}
