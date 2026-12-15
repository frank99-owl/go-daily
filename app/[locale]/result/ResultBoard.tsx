"use client";

import { ChevronLeft, ChevronRight, Pause, Play, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { LocalizedLink } from "@/components/LocalizedLink";
import { PuzzleBoard } from "@/components/PuzzleBoard";
import { coordEquals } from "@/lib/board/board";
import { advance, initialPosition, replaySolution, type Position } from "@/lib/board/position";
import { useLocale } from "@/lib/i18n/i18n";
import { localePath } from "@/lib/i18n/localePath";
import { localized } from "@/lib/i18n/localized";
import { track } from "@/lib/posthog/events";
import type { EventMap } from "@/lib/posthog/eventTypes";
import type { AttemptRecord, Coord, PublicPuzzle, PuzzleReveal } from "@/types";

type Props = {
  puzzle: PublicPuzzle;
  attempt: AttemptRecord;
  reveal: PuzzleReveal | null;
  source: "result" | "onboarding_result";
  retryPath: string;
  error: string | null;
  reload: () => void;
};

const quiet =
  "inline-flex max-md:min-h-11 items-center justify-center gap-1.5 rounded-full border border-white/10 px-4 py-2 text-sm text-white/60 hover:text-white transition-colors disabled:opacity-40";
const primary =
  "inline-flex max-md:min-h-11 items-center justify-center gap-1.5 rounded-full bg-white/10 px-5 py-2 text-sm font-medium text-white hover:bg-[var(--color-accent)] hover:text-black transition-colors";
const icon =
  "inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-white/10 disabled:opacity-30";

export function ResultBoard({ puzzle, attempt, reveal, source, retryPath, error, reload }: Props) {
  const { locale, t } = useLocale();
  const copy = t.board;
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const start = useMemo(() => initialPosition(puzzle), [puzzle]);
  const submitted = useMemo(() => {
    if (!attempt.userMove) return null;
    const step = advance(start, attempt.userMove);
    return step.legal ? step.position : null;
  }, [start, attempt.userMove]);
  const frames = useMemo(
    () => replaySolution(start, reveal?.solutionSequence ?? []),
    [start, reveal],
  );
  const maxStep = Math.max(0, frames.length - 1);
  const [step, setStep] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [line, setLine] = useState<Position[] | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [usedReference, setUsedReference] = useState(false);
  const seen = useRef(new Set<string>());
  const onSolution = step !== null && !!reveal;
  const exploring = line !== null && !onSolution;
  const position = onSolution ? (frames[step] ?? start) : (line?.at(-1) ?? submitted ?? start);
  const { lastMove, captured } = position;
  const reply = reveal?.reply;
  const reference =
    reply &&
    submitted &&
    !attempt.correct &&
    attempt.userMove &&
    coordEquals(reply.from, attempt.userMove) &&
    reply.move.color === submitted.toPlay
      ? reply.move
      : null;
  const context = {
    locale,
    source,
    tag: puzzle.tag,
    difficulty: puzzle.difficulty,
    contentTier:
      puzzle.coachAccess?.contentTier ??
      (puzzle.coachAvailable ? ("coach-ready" as const) : ("basic-explained" as const)),
  };
  const report = (action: EventMap["puzzle_study"]["action"]) => {
    if (seen.current.has(action)) return;
    seen.current.add(action);
    track("puzzle_study", { ...context, action, result: attempt.correct ? "correct" : "wrong" });
  };
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!playing || step === null || step >= maxStep) return;
    const timer = window.setTimeout(() => setStep(step + 1), 1200);
    return () => window.clearTimeout(timer);
  }, [playing, step, maxStep]);

  function showSolution(next: number, autoplay = false) {
    if (!reveal) return;
    // The button that opened the solution disappears. Keep the arrows and
    // Escape working even when the player used the pointer to open it.
    if (!onSolution) root.current?.focus({ preventScroll: true });
    if (!seen.current.has("solution")) {
      seen.current.add("solution");
      track("solution_viewed", context);
    }
    setWarning(null);
    setPlaying(autoplay);
    setStep(Math.min(maxStep, Math.max(0, next)));
  }
  function closeView() {
    setWarning(null);
    setPlaying(false);
    root.current?.focus({ preventScroll: true });
    if (onSolution) setStep(null);
    else {
      setLine(null);
      setUsedReference(false);
    }
  }
  function play(coord: Coord, fromLibrary = false) {
    const next = advance(position, coord);
    if (!next.legal) {
      setWarning(next.reason === "ko" ? copy.ko : copy.illegal);
      return;
    }
    setWarning(null);
    report(fromLibrary ? "reference" : "play_reply");
    if (!line?.length) setUsedReference(fromLibrary);
    setLine([...(line ?? []), next.position]);
  }
  const handleKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape" && (onSolution || exploring)) {
      event.preventDefault();
      closeView();
    } else if (event.key.toLowerCase() === "r") {
      event.preventDefault();
      report("retry");
      router.push(localePath(locale, retryPath));
    } else if (
      !exploring &&
      maxStep > 0 &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight")
    ) {
      event.preventDefault();
      if (event.key === "ArrowRight") showSolution((step ?? 0) + 1);
      else if (step === 1 && maxStep === 1) closeView();
      else if (step !== null && step > 0) showSolution(step - 1);
    }
  };

  const label = onSolution
    ? copy.solution
    : exploring
      ? usedReference && line.length === 1
        ? copy.reference
        : copy.analysis
      : copy.submitted;
  const solutionVisible = onSolution || (attempt.correct && !exploring);
  return (
    <div
      ref={root}
      tabIndex={0}
      onKeyDownCapture={handleKeys}
      className="flex flex-col gap-6 focus:outline-none"
    >
      <PuzzleBoard
        puzzle={puzzle}
        stones={position.stones}
        toPlay={position.toPlay}
        lastMove={onSolution || exploring ? lastMove : null}
        moveNumbers={exploring || onSolution ? position.numbers : undefined}
        highlight={onSolution && maxStep === 0 ? reveal.correct : undefined}
        onPlay={exploring ? (coord) => play(coord) : undefined}
        keyboardEnabled={exploring}
        focusOnMount={exploring}
        disabled={!exploring}
        keyboardHint={exploring ? copy.studyKeys : t.result.keyboardShortcuts}
        status={
          <>
            <span>{label}</span>
            {lastMove && (
              <>
                {" "}
                ·{" "}
                <span className="tabular-nums">
                  ({lastMove.x},{lastMove.y})
                </span>
              </>
            )}
            {captured > 0 && <> · {copy.captures.replace("{{count}}", String(captured))}</>}
          </>
        }
      />
      <div className="mx-auto flex w-full max-w-[520px] flex-col items-center gap-3">
        {exploring && (
          <div className="flex w-full flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
            <div className="flex items-center gap-2 text-sm" aria-live="polite">
              <span
                className={`h-4 w-4 rounded-full border border-white/40 ${position.toPlay === "black" ? "bg-black" : "bg-white"}`}
              />
              {position.toPlay === "black" ? copy.black : copy.white}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!line.length}
                className={quiet}
                onClick={() => {
                  setLine(line.slice(0, -1));
                  setWarning(null);
                  if (line.length === 1) setUsedReference(false);
                }}
              >
                {copy.undo}
              </button>
              <button
                type="button"
                aria-label={copy.exit}
                title={copy.exit}
                onClick={closeView}
                className={icon}
              >
                <X size={18} />
              </button>
            </div>
          </div>
        )}
        {warning && (
          <p role="alert" className="text-center text-sm text-[var(--color-warn)]">
            {warning}
          </p>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          {onSolution ? (
            <>
              {maxStep > 1 && (
                <div className="inline-flex items-center rounded-full border border-white/10 text-sm tabular-nums">
                  <button
                    type="button"
                    className={icon}
                    aria-label={copy.previous}
                    onClick={() => showSolution(step - 1)}
                    disabled={step <= 0}
                  >
                    <ChevronLeft size={18} />
                  </button>
                  <span aria-live="polite">
                    {step} / {maxStep}
                  </span>
                  <button
                    type="button"
                    className={icon}
                    aria-label={copy.next}
                    onClick={() => showSolution(step + 1)}
                    disabled={step >= maxStep}
                  >
                    <ChevronRight size={18} />
                  </button>
                  <button
                    type="button"
                    className={icon}
                    aria-label={playing && step < maxStep ? copy.pause : t.result.playSolution}
                    onClick={() =>
                      showSolution(step === maxStep ? 1 : step, !playing || step === maxStep)
                    }
                  >
                    {playing && step < maxStep ? <Pause size={16} /> : <Play size={16} />}
                  </button>
                </div>
              )}
              <button type="button" className={quiet} onClick={closeView}>
                {line ? copy.backToLine : t.result.hideAnswer}
              </button>
            </>
          ) : (
            <>
              {submitted && !exploring && (
                <button
                  type="button"
                  className={quiet}
                  onClick={() => {
                    setLine([]);
                    report("explore");
                  }}
                >
                  {copy.explore}
                </button>
              )}
              {exploring && !line.length && reference && (
                <button type="button" className={quiet} onClick={() => play(reference, true)}>
                  {copy.showReply}
                </button>
              )}
              {reveal && (
                <button type="button" className={primary} onClick={() => showSolution(1, true)}>
                  <Play size={14} aria-hidden />
                  {maxStep ? t.result.playSolution : t.result.viewAnswer}
                </button>
              )}
            </>
          )}
          {!attempt.correct && !exploring && (
            <LocalizedLink href={retryPath} onClick={() => report("retry")} className={quiet}>
              {t.result.retry}
            </LocalizedLink>
          )}
        </div>
        {exploring && <p className="text-center text-sm text-white/55">{copy.localOnly}</p>}
      </div>
      {error ? (
        <div className="flex flex-wrap items-center justify-center gap-3 rounded-xl border border-white/10 p-4 text-sm">
          <p role="alert" className="text-[var(--color-warn)]">
            {error}
          </p>
          <button type="button" className={quiet} onClick={reload}>
            {copy.reload}
          </button>
        </div>
      ) : !reveal ? (
        <p role="status" className="text-sm text-center text-white/55">
          {t.result.explanationLoading}
        </p>
      ) : solutionVisible ? (
        <section className="rounded-xl border border-white/10 bg-white/[0.04] p-5">
          <h2 className="mb-3 text-xs font-medium uppercase tracking-[0.2em] text-[var(--color-accent)]">
            {t.result.explanationTitle}
          </h2>
          <p className="text-sm leading-relaxed text-white/75">
            {localized(reveal.solutionNote, locale).replace(/^\[SYSTEM ANCHOR\]\s*/, "")}
          </p>
        </section>
      ) : null}
    </div>
  );
}
