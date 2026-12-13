import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ReviewClient } from "@/app/[locale]/review/ReviewClient";
import { LocaleProvider } from "@/lib/i18n/i18n";
import { loadAttempts } from "@/lib/storage/storage";
import type { AttemptRecord, PuzzleSummary } from "@/types";

const trackMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/storage/storage", () => ({
  loadAttempts: vi.fn(),
}));

vi.mock("@/lib/posthog/events", () => ({
  track: trackMock,
}));

function summary(
  id: string,
  label: string,
  tag: PuzzleSummary["tag"] = "life-death",
): PuzzleSummary {
  return {
    id,
    difficulty: 2,
    source: "test",
    date: "2026-04-24",
    prompt: {
      zh: label,
      en: label,
      ja: label,
      ko: label,
    },
    boardSize: 9,
    tag,
  };
}

function wrongAttempt(puzzleId: string, solvedAtMs: number): AttemptRecord {
  return {
    puzzleId,
    date: "2026-04-24",
    userMove: null,
    correct: false,
    solvedAtMs,
  };
}

describe("ReviewClient", () => {
  beforeEach(() => {
    vi.mocked(loadAttempts).mockReset();
    trackMock.mockReset();
  });

  it("reopens a solved puzzle on a later miss, even with unordered history", async () => {
    vi.mocked(loadAttempts).mockReturnValue([
      wrongAttempt("again", 3000),
      { ...wrongAttempt("cleared", 2000), correct: true },
      { ...wrongAttempt("again", 1000), correct: true },
      wrongAttempt("cleared", 1000),
    ]);
    render(
      <LocaleProvider initialLocale="en">
        <ReviewClient summaries={[summary("again", "Try again"), summary("cleared", "Done")]} />
      </LocaleProvider>,
    );
    expect(await screen.findByText("Try again")).toBeInTheDocument();
    expect(screen.queryByText("Done")).toBeNull();
  });

  it("caps Free review at the configured limit and shows an upgrade CTA", async () => {
    const summaries = Array.from({ length: 25 }, (_, index) =>
      summary(`puzzle-${index}`, `Puzzle ${index}`),
    );
    vi.mocked(loadAttempts).mockReturnValue(
      summaries.map((item, index) => wrongAttempt(item.id, 1_000 + index)),
    );

    render(
      <LocaleProvider initialLocale="en">
        <ReviewClient summaries={summaries} viewerPlan="free" freeLimit={20} />
      </LocaleProvider>,
    );

    expect(await screen.findByText("Puzzle 24")).toBeInTheDocument();
    expect(screen.getByText("Upgrade to Pro")).toBeInTheDocument();
    expect(screen.queryByText("Puzzle 0")).toBeNull();
    fireEvent.click(screen.getByText("Puzzle 24"));

    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith("review_page_viewed", {
        locale: "en",
        source: "review",
        plan: "free",
        result: "has_items",
      });
    });
    expect(trackMock).toHaveBeenCalledWith("review_item_opened", {
      locale: "en",
      source: "review",
      plan: "free",
      tag: "life-death",
      difficulty: 2,
    });
  });

  it("shows today's review summary and explains the first focus", async () => {
    const summaries = [
      summary("life-1", "Life problem", "life-death"),
      summary("tesuji-1", "Tesuji problem", "tesuji"),
    ];
    vi.mocked(loadAttempts).mockReturnValue([
      wrongAttempt("life-1", 1_000),
      wrongAttempt("tesuji-1", 2_000),
    ]);

    render(
      <LocaleProvider initialLocale="en">
        <ReviewClient summaries={summaries} viewerPlan="guest" now={new Date("2026-05-18")} />
      </LocaleProvider>,
    );

    expect(await screen.findByText("Today's review summary")).toBeInTheDocument();
    expect(screen.getByText("Due now")).toBeInTheDocument();
    expect(screen.getByText("Cleared")).toBeInTheDocument();
    expect(screen.getByText(/Start with/)).toHaveTextContent("Life & Death");
  });

  it("filters the visible queue and changes the starting puzzle without counting another page view", async () => {
    const summaries = [
      summary("old", "Hidden", "opening"),
      summary("a", "A", "life-death"),
      summary("b", "B", "tesuji"),
      summary("c", "C", "life-death"),
    ];
    vi.mocked(loadAttempts).mockReturnValue(summaries.map((p, i) => wrongAttempt(p.id, i + 1)));
    render(
      <LocaleProvider initialLocale="en">
        <ReviewClient summaries={summaries} viewerPlan="free" freeLimit={3} />
      </LocaleProvider>,
    );
    const start = await screen.findByRole("link", { name: "Start review" });
    expect(start).toHaveAttribute("href", "/en/puzzles/c");
    expect(screen.queryByRole("button", { name: /Opening/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Tesuji/ }));
    expect(start).toHaveAttribute("href", "/en/puzzles/b");
    expect(screen.queryByText("C")).toBeNull();
    expect(trackMock.mock.calls.filter(([event]) => event === "review_page_viewed")).toHaveLength(
      1,
    );
  });

  it("keeps the empty state stable with no local attempts", async () => {
    vi.mocked(loadAttempts).mockReturnValue([]);

    render(
      <LocaleProvider initialLocale="en">
        <ReviewClient summaries={[summary("life-1", "Life problem")]} viewerPlan="guest" />
      </LocaleProvider>,
    );

    expect(await screen.findByText("Today's review summary")).toBeInTheDocument();
    expect(screen.getByText("No mistakes to review — keep it up!")).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("href", "/en/today");
  });

  it("keeps long lists accessible in batches and resets when a filter changes", async () => {
    const summaries = Array.from({ length: 26 }, (_, i) =>
      summary(String(i), `Item ${i}`, i === 0 ? "tesuji" : "opening"),
    );
    vi.mocked(loadAttempts).mockReturnValue(summaries.map((p, i) => wrongAttempt(p.id, i + 1)));
    render(
      <LocaleProvider initialLocale="en">
        <ReviewClient summaries={summaries} />
      </LocaleProvider>,
    );
    const more = await screen.findByRole("button", { name: "Show more" });
    expect(screen.queryByText("Item 0")).toBeNull();
    fireEvent.click(more);
    expect(screen.getByText("Item 0")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Opening/ }));
    expect(screen.getByRole("button", { name: "Show more" })).toBeInTheDocument();
  });

  it("uses server-provided SRS cards for Pro review", async () => {
    const summaries = [summary("puzzle-1", "Local wrong"), summary("puzzle-2", "SRS due")];
    vi.mocked(loadAttempts).mockReturnValue([wrongAttempt("puzzle-1", 1_000)]);

    render(
      <LocaleProvider initialLocale="en">
        <ReviewClient
          summaries={summaries}
          viewerPlan="pro"
          reviewDay="2026-04-24"
          timeZone="Asia/Singapore"
          now={new Date("2026-04-23T10:00:00Z")}
          srsItems={[
            {
              puzzleId: "puzzle-2",
              dueDate: "2026-04-24",
              intervalDays: 0,
              easeFactor: 2.18,
              lastReviewedAt: "2026-04-24T00:00:00.000Z",
              lastAttemptedMs: Date.parse("2026-04-23T17:00:00Z"),
              attemptCount: 1,
            },
          ]}
        />
      </LocaleProvider>,
    );

    expect(await screen.findByText("SRS due")).toBeInTheDocument();
    expect(screen.getByText("Spaced review for puzzles due today or earlier")).toBeInTheDocument();
    expect(screen.getByText("Overdue").nextElementSibling).toHaveTextContent(/^0$/);
    expect(screen.getByText(/Apr 24/)).toBeInTheDocument();
    expect(screen.queryByText("Local wrong")).toBeNull();
    expect(trackMock).toHaveBeenCalledWith("review_page_viewed", {
      locale: "en",
      source: "review",
      plan: "pro",
      result: "has_items",
    });
  });
});
