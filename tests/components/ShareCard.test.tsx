import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShareCard } from "@/components/ShareCard";
import { computeCrop } from "@/lib/board/board";
import { LocaleProvider } from "@/lib/i18n/i18n";
import type { PublicPuzzle } from "@/types";

const puzzle: PublicPuzzle = {
  id: "share-001",
  date: "2026-04-24",
  boardSize: 9,
  stones: [
    { x: 3, y: 3, color: "black" },
    { x: 4, y: 4, color: "white" },
  ],
  toPlay: "black",
  tag: "life-death",
  difficulty: 2,
  prompt: {
    zh: "黑先活",
    en: "Black to live",
    ja: "黒先活",
    ko: "흑선활",
  },
  source: "2026-04-24",
  coachAvailable: false,
};

function renderShareCard() {
  return render(
    <LocaleProvider initialLocale="en">
      <ShareCard puzzle={puzzle} correct elapsedSeconds={18} />
    </LocaleProvider>,
  );
}

function defineNavigatorShare({
  canShare,
  share,
}: {
  canShare: (data: ShareData) => boolean;
  share: (data: ShareData) => Promise<void>;
}) {
  Object.defineProperty(window.navigator, "canShare", {
    value: canShare,
    configurable: true,
  });
  Object.defineProperty(window.navigator, "share", {
    value: share,
    configurable: true,
  });
}

describe("ShareCard", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://go-daily.app");
    Object.defineProperty(HTMLCanvasElement.prototype, "toDataURL", {
      value: vi.fn(() => "data:image/png;base64,go-daily"),
      configurable: true,
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
      value: vi.fn((callback: BlobCallback) => {
        callback(new Blob(["png"], { type: "image/png" }));
      }),
      configurable: true,
    });
    vi.mocked(HTMLAnchorElement.prototype.click).mockClear();
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    Reflect.deleteProperty(navigator, "clipboard");
    Reflect.deleteProperty(navigator, "canShare");
    Reflect.deleteProperty(navigator, "share");
  });

  it("renders the localized download and share buttons", () => {
    renderShareCard();

    expect(screen.getByRole("button", { name: "Download image" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Share" })).toBeInTheDocument();
  });

  it("draws a PNG and triggers a download", () => {
    renderShareCard();

    fireEvent.click(screen.getByRole("button", { name: "Download image" }));

    expect(HTMLCanvasElement.prototype.toDataURL).toHaveBeenCalledWith("image/png");
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
  });

  it("uses Web Share when files are supported", async () => {
    const canShare = vi.fn(() => true);
    const share = vi.fn(async () => {});
    defineNavigatorShare({ canShare, share });

    renderShareCard();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));

    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(canShare).toHaveBeenCalledWith(
      expect.objectContaining({
        files: expect.any(Array),
        title: "go-daily",
        text: "Black to live · Correct!",
        url: "https://go-daily.app/en/puzzles/share-001?via=share",
      }),
    );
  });

  it("omits a verdict from both the saved diagram and the share message without a recorded move", async () => {
    const share = vi.fn(async () => {});
    defineNavigatorShare({ canShare: () => true, share });
    render(
      <LocaleProvider initialLocale="en">
        <ShareCard puzzle={puzzle} correct={null} />
      </LocaleProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() =>
      expect(share).toHaveBeenCalledWith(expect.objectContaining({ text: "Black to live" })),
    );
    const labels = vi
      .mocked(document.createElement("canvas").getContext("2d")!.fillText)
      .mock.calls.map(([text]) => text);
    expect(labels).toContain("Black to live");
    expect(labels).not.toContain("Not quite");
    expect(labels).not.toContain("Correct!");
  });

  it("copies the public puzzle URL with no result or session data", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(
      <LocaleProvider initialLocale="zh">
        <ShareCard puzzle={{ ...puzzle, id: "a/b" }} correct={false} />
      </LocaleProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "复制题目链接" }));
    await screen.findByText("链接已复制");
    expect(writeText).toHaveBeenCalledWith("https://go-daily.app/zh/puzzles/a%2Fb?via=share");
  });

  it("provides a selectable URL if clipboard access fails", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("disabled")) },
    });
    renderShareCard();
    fireEvent.click(screen.getByRole("button", { name: "Copy puzzle link" }));
    expect(await screen.findByRole("textbox")).toHaveValue(
      "https://go-daily.app/en/puzzles/share-001?via=share",
    );
  });

  it("still shares the puzzle when only links are supported", async () => {
    const share = vi.fn(async () => {});
    defineNavigatorShare({ canShare: (data) => !data.files, share });
    renderShareCard();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() =>
      expect(share).toHaveBeenCalledWith({
        title: "go-daily",
        text: "Black to live",
        url: "https://go-daily.app/en/puzzles/share-001?via=share",
      }),
    );
  });

  it("keeps the outermost intersections inside square crops", () => {
    expect(computeCrop(19, [{ x: 19, y: 19 }])).toEqual({
      xMin: 17,
      xMax: 19,
      yMin: 17,
      yMax: 19,
    });
    expect(
      computeCrop(19, [
        { x: 1, y: 1 },
        { x: 5, y: 3 },
      ]),
    ).toEqual({ xMin: 1, xMax: 7, yMin: 1, yMax: 7 });
  });

  it("falls back to image download when Web Share cannot share files", async () => {
    defineNavigatorShare({
      canShare: vi.fn(() => false),
      share: vi.fn(async () => {}),
    });

    renderShareCard();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));

    await waitFor(() => {
      expect(HTMLCanvasElement.prototype.toDataURL).toHaveBeenCalledWith("image/png");
    });
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
  });
});
