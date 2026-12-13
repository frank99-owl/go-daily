import { indexAttempts } from "@/lib/puzzle/puzzleStatus";
import type { ReviewSrsItem } from "@/lib/puzzle/reviewSrs";
import type { AttemptRecord, PuzzleSummary, PuzzleTag } from "@/types";

export interface ReviewListItem {
  puzzle: PuzzleSummary;
  lastMs: number;
  attemptCount: number;
}

export function buildReviewQueue({
  summaries,
  attempts,
  due,
  limit,
  day,
}: {
  summaries: PuzzleSummary[];
  attempts: AttemptRecord[];
  due?: ReviewSrsItem[];
  limit?: number;
  day: string;
}) {
  const items: ReviewListItem[] = [];
  let cleared = 0;
  let overdue = 0;
  if (due) {
    // The server has already ranked due cards. Keep its order and calendar day.
    const byId = new Map(summaries.map((s) => [s.id, s]));
    for (const item of due) {
      const puzzle = byId.get(item.puzzleId);
      if (!puzzle || item.dueDate > day) continue;
      if (item.dueDate < day) overdue++;
      items.push({ puzzle, lastMs: item.lastAttemptedMs, attemptCount: item.attemptCount });
    }
  } else {
    const progress = indexAttempts(attempts);
    for (const puzzle of summaries) {
      const entry = progress.get(puzzle.id);
      if (!entry?.missed) continue;
      if (entry.latest.correct) cleared++;
      else items.push({ puzzle, lastMs: entry.latest.solvedAtMs, attemptCount: entry.count });
    }
    items.sort((a, b) => b.lastMs - a.lastMs);
  }

  // Filter and recommend only inside the visible set, including on Free.
  const visible = items.slice(0, limit);
  const counts = new Map<PuzzleTag, number>();
  for (const { puzzle } of visible) counts.set(puzzle.tag, (counts.get(puzzle.tag) ?? 0) + 1);
  const topics = Array.from(counts.entries()).sort(([a, n], [b, m]) => m - n || a.localeCompare(b));
  const focus = due ? visible[0] : visible.find((item) => item.puzzle.tag === topics[0]?.[0]);
  return {
    visible,
    topics,
    focus,
    cleared,
    overdue,
    total: items.length,
    hidden: items.length - visible.length,
  };
}
