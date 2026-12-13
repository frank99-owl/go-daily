import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, beforeEach, vi } from "vitest";

import { StatsClient } from "@/app/[locale]/stats/StatsClient";
import { LocaleProvider } from "@/lib/i18n/i18n";
import { replaceAttempts } from "@/lib/storage/storage";
import type { PuzzleSummary } from "@/types";

const trackMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/posthog/events", () => ({
  track: trackMock,
}));

function summary(id: string, tag: PuzzleSummary["tag"]): PuzzleSummary {
  return {
    id,
    difficulty: 3,
    source: "test",
    date: "2026-05-01",
    prompt: {
      zh: id,
      en: id,
      ja: id,
      ko: id,
    },
    boardSize: 9,
    tag,
  };
}

function createStorage() {
  return {
    store: {} as Record<string, string>,
    getItem(key: string) {
      return this.store[key] ?? null;
    },
    setItem(key: string, value: string) {
      this.store[key] = value;
    },
    removeItem(key: string) {
      delete this.store[key];
    },
    clear() {
      this.store = {};
    },
    get length() {
      return Object.keys(this.store).length;
    },
    key(index: number) {
      return Object.keys(this.store)[index] ?? null;
    },
  };
}

describe("StatsClient", () => {
  beforeEach(() => {
    trackMock.mockReset();
    Object.defineProperty(window, "localStorage", {
      value: createStorage(),
      writable: true,
    });
    replaceAttempts([]);
  });

  it("shows backup controls even when there are no records", async () => {
    render(
      <LocaleProvider initialLocale="en">
        <StatsClient />
      </LocaleProvider>,
    );

    expect(await screen.findByText("Backup & restore")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export records" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import records" })).toBeInTheDocument();
  });

  it("imports a backup file and refreshes the stats view", async () => {
    const { container } = render(
      <LocaleProvider initialLocale="en">
        <StatsClient />
      </LocaleProvider>,
    );

    const input = container.querySelector('input[type="file"]') as HTMLInputElement | null;
    expect(input).not.toBeNull();

    const file = new File(
      [
        JSON.stringify({
          version: 1,
          app: "go-daily",
          exportedAt: "2026-04-21T00:00:00.000Z",
          data: {
            attempts: [
              {
                puzzleId: "cld-001",
                date: "2026-04-21",
                userMove: { x: 19, y: 1 },
                correct: true,
                solvedAtMs: 123,
              },
            ],
          },
        }),
      ],
      "backup.json",
      { type: "application/json" },
    );

    fireEvent.change(input!, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText("Imported 1 new record(s). 1 total saved.")).toBeInTheDocument();
    });

    expect(screen.getByText("Puzzles solved")).toBeInTheDocument();
    // The tracking effect fires on a later render than the import message,
    // so poll instead of asserting synchronously (flaked on slow CI runners).
    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith("stats_page_viewed", {
        locale: "en",
        source: "stats",
        result: "has_attempts",
      });
    });
  });

  it("shows weak topics, trend, and review completion when history exists", async () => {
    const { container } = render(
      <LocaleProvider initialLocale="en">
        <StatsClient
          summaries={[
            summary("life-1", "life-death"),
            summary("tesuji-1", "tesuji"),
            summary("cleared-1", "endgame"),
          ]}
          now={new Date("2026-05-18T12:00:00")}
        />
      </LocaleProvider>,
    );

    const input = container.querySelector('input[type="file"]') as HTMLInputElement | null;
    expect(input).not.toBeNull();

    const file = new File(
      [
        JSON.stringify({
          version: 1,
          app: "go-daily",
          exportedAt: "2026-05-18T00:00:00.000Z",
          data: {
            attempts: [
              {
                puzzleId: "life-1",
                date: "2026-05-18",
                userMove: null,
                correct: false,
                solvedAtMs: 1_000,
              },
              {
                puzzleId: "tesuji-1",
                date: "2026-05-17",
                userMove: null,
                correct: false,
                solvedAtMs: 2_000,
              },
              {
                puzzleId: "cleared-1",
                date: "2026-05-16",
                userMove: null,
                correct: false,
                solvedAtMs: 3_000,
              },
              {
                puzzleId: "cleared-1",
                date: "2026-05-18",
                userMove: null,
                correct: true,
                solvedAtMs: 4_000,
              },
            ],
          },
        }),
      ],
      "backup.json",
      { type: "application/json" },
    );

    fireEvent.change(input!, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText("Training focus")).toBeInTheDocument();
    });

    expect(screen.getByText("Puzzles solved").nextElementSibling).toHaveTextContent(/^1$/);
    expect(screen.getByRole("link", { name: "Open review" })).toHaveAttribute("href", "/en/review");
    expect(screen.getByText("Life & Death · 1")).toBeInTheDocument();
    expect(screen.getByText("Shape reading · 2")).toBeInTheDocument();
    expect(screen.getByText("1/4 correct · 25%")).toBeInTheDocument();
    expect(screen.getByText("33%")).toBeInTheDocument();
    expect(screen.getByText("1 cleared · 2 waiting")).toBeInTheDocument();
  });
});
