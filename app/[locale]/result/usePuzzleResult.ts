"use client";

import { useEffect, useState } from "react";

import { attemptKey } from "@/lib/storage/attemptKey";
import {
  getAttemptFor,
  getAttemptsFor,
  isAttemptStorageTemporary,
  loadAttempts,
  replaceAttempts,
} from "@/lib/storage/storage";
import type { AttemptRecord, PuzzleReveal } from "@/types";
import { PuzzleRevealSchema } from "@/types/schemas";

type Snapshot = {
  attempt: AttemptRecord | null;
  history: AttemptRecord[];
  allAttempts: AttemptRecord[];
  temporary: boolean;
  reveal: PuzzleReveal | null;
  status: "loading" | "missing" | "ready" | "error" | "limited";
};

class RequestError extends Error {
  constructor(readonly status: number) {
    super("Puzzle request failed");
  }
}

async function post(path: string, body: object, signal: AbortSignal) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw new RequestError(response.status);
  return response.json();
}

async function refresh(attempt: AttemptRecord, signal: AbortSignal) {
  const { puzzleId, userMove } = attempt;
  const data = await post("/api/puzzle/attempt", { puzzleId, userMove }, signal);
  if (
    typeof data.correct !== "boolean" ||
    typeof data.revealToken !== "string" ||
    !data.revealToken
  ) {
    throw new Error("Invalid attempt response");
  }
  const updated: AttemptRecord = {
    ...attempt,
    correct: data.correct,
    revealToken: data.revealToken,
  };
  if (!signal.aborted) {
    const key = attemptKey(attempt);
    replaceAttempts(loadAttempts().map((item) => (attemptKey(item) === key ? updated : item)));
  }
  return updated;
}

async function reveal(attempt: AttemptRecord, signal: AbortSignal) {
  const { puzzleId, revealToken } = attempt;
  const data = await post("/api/puzzle/reveal", { puzzleId, revealToken }, signal);
  return PuzzleRevealSchema.parse(data);
}

function snapshot(
  puzzleId: string,
  attempt: AttemptRecord | null,
  status: Snapshot["status"],
  solution: PuzzleReveal | null = null,
): Snapshot {
  return {
    attempt,
    history: getAttemptsFor(puzzleId),
    allAttempts: loadAttempts(),
    temporary: isAttemptStorageTemporary(),
    reveal: solution,
    status,
  };
}

/** Refresh only an absent or rejected proof, once. Never replay an attempt
 * on a rate limit, service outage or malformed solution. */
export function usePuzzleResult(puzzleId: string) {
  const [state, setState] = useState<Snapshot | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      let attempt = getAttemptFor(puzzleId);
      if (!attempt) {
        setState(snapshot(puzzleId, null, "missing"));
        return;
      }
      if (!attempt.revealToken && !attempt.userMove) {
        setState(snapshot(puzzleId, attempt, "missing"));
        return;
      }
      setState(snapshot(puzzleId, attempt, "loading"));
      try {
        let solution: PuzzleReveal;
        if (attempt.revealToken) {
          try {
            solution = await reveal(attempt, signal);
          } catch (err) {
            if (
              signal.aborted ||
              !(err instanceof RequestError) ||
              err.status !== 401 ||
              !attempt.userMove
            )
              throw err;
            attempt = await refresh(attempt, signal);
            solution = await reveal(attempt, signal);
          }
        } else {
          attempt = await refresh(attempt, signal);
          solution = await reveal(attempt, signal);
        }
        if (!signal.aborted) setState(snapshot(puzzleId, attempt, "ready", solution));
      } catch (err) {
        if (!signal.aborted)
          setState(
            snapshot(
              puzzleId,
              attempt,
              err instanceof RequestError && err.status === 429 ? "limited" : "error",
            ),
          );
      }
    }
    void load();
    return () => controller.abort();
  }, [puzzleId, retry]);
  return { state, reload: () => setRetry((n) => n + 1) };
}
