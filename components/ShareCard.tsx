"use client";

import { Download, Link2, Share2 } from "lucide-react";
import { useRef, useState } from "react";

import { fullWindow, starPoints, type BoardWindow } from "@/lib/board/board";
import { useLocale } from "@/lib/i18n/i18n";
import { localePath } from "@/lib/i18n/localePath";
import { localized } from "@/lib/i18n/localized";
import { absoluteUrl } from "@/lib/siteUrl";
import type { Locale, PublicPuzzle, Stone } from "@/types";

type Props = {
  puzzle: PublicPuzzle;
  correct: boolean;
  elapsedSeconds?: number;
};

const CROP_PAD = 2;

/** Compute bounding box of stones + padding, kept square and inside the one-based board. */
export function computeCrop(size: number, stones: Stone[]): BoardWindow {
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

/** Verdict font matches the Hero title font per locale. */
function getVerdictFont(locale: Locale): string {
  switch (locale) {
    case "zh":
      return '"Zhi Mang Xing Full", "Zhi Mang Xing Hero", cursive';
    case "ja":
      return '"Shippori Mincho", serif';
    case "ko":
      return '"Gowun Batang", serif';
    case "en":
      return '"Playfair Display", serif';
  }
}

/** Brand font — always English Playfair Display, regardless of locale. */
const BRAND_FONT = '"Playfair Display", Georgia, serif';

// Paints a 1080x1080 card where the frame IS the Go board.
export function ShareCard({ puzzle, correct, elapsedSeconds }: Props) {
  const { t, locale } = useLocale();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [sharing, setSharing] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "manual">("idle");
  const path = localePath(locale, `/puzzles/${encodeURIComponent(puzzle.id)}`);
  const puzzleUrl = absoluteUrl(path + "?via=share");
  const prompt = localized(puzzle.prompt, locale);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(puzzleUrl);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("manual");
    }
  }

  function drawCard(): HTMLCanvasElement {
    const size = 1080;
    const canvas = canvasRef.current ?? document.createElement("canvas");
    canvasRef.current = canvas;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return canvas;

    // ── Pure black background ──
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, size, size);

    // Crop 19×19 diagrams to the problem area.
    const shouldCrop = puzzle.boardSize === 19;
    const win = shouldCrop
      ? computeCrop(puzzle.boardSize, puzzle.stones)
      : fullWindow(puzzle.boardSize);

    const cellsAcross = win.xMax - win.xMin + 1;

    // ── Board geometry ──
    // Keep the prompt and puzzle URL below the board on every board size.
    const boardPx = 744;
    const boardX = (size - boardPx) / 2;
    const boardY = 130;

    const pad = Math.max(boardPx * 0.06, boardPx / (2 * cellsAcross));
    const usable = boardPx - pad * 2;
    const step = usable / Math.max(1, cellsAcross - 1);
    const px_ = (i: number) => pad + (i - win.xMin) * step;
    const py_ = (j: number) => pad + (j - win.yMin) * step;

    // Board background
    ctx.fillStyle = "#1f1611";
    ctx.fillRect(boardX, boardY, boardPx, boardPx);

    // Grid lines
    ctx.strokeStyle = "rgba(0, 242, 255, 0.35)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = win.xMin; i <= win.xMax; i++) {
      ctx.moveTo(boardX + px_(i), boardY + py_(win.yMin));
      ctx.lineTo(boardX + px_(i), boardY + py_(win.yMax));
    }
    for (let j = win.yMin; j <= win.yMax; j++) {
      ctx.moveTo(boardX + px_(win.xMin), boardY + py_(j));
      ctx.lineTo(boardX + px_(win.xMax), boardY + py_(j));
    }
    ctx.stroke();

    // Star points (only those inside the window)
    ctx.fillStyle = "rgba(0, 242, 255, 0.6)";
    const starR = Math.max(3, step * 0.08);
    for (const s of starPoints(puzzle.boardSize as 9 | 13 | 19)) {
      if (s.x < win.xMin || s.x > win.xMax || s.y < win.yMin || s.y > win.yMax) continue;
      ctx.beginPath();
      ctx.arc(boardX + px_(s.x), boardY + py_(s.y), starR, 0, Math.PI * 2);
      ctx.fill();
    }

    // ── Stones with 3D sphere look ──
    const stoneR = step * 0.46;
    const drawStone = (cx: number, cy: number, color: "black" | "white") => {
      const r = stoneR;

      // Main spherical gradient
      const grad = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.05, cx, cy, r);
      if (color === "black") {
        grad.addColorStop(0, "#bbb");
        grad.addColorStop(0.08, "#555");
        grad.addColorStop(0.3, "#1a1a1a");
        grad.addColorStop(1, "#050505");
      } else {
        grad.addColorStop(0, "#ffffff");
        grad.addColorStop(0.15, "#eeeeee");
        grad.addColorStop(0.5, "#cccccc");
        grad.addColorStop(1, "#888888");
      }
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();

      // Specular highlight dot
      const hlR = r * 0.22;
      const hlX = cx - r * 0.32;
      const hlY = cy - r * 0.32;
      const hlGrad = ctx.createRadialGradient(hlX, hlY, 0, hlX, hlY, hlR);
      if (color === "black") {
        hlGrad.addColorStop(0, "rgba(255,255,255,0.5)");
        hlGrad.addColorStop(1, "rgba(255,255,255,0)");
      } else {
        hlGrad.addColorStop(0, "rgba(255,255,255,0.7)");
        hlGrad.addColorStop(1, "rgba(255,255,255,0)");
      }
      ctx.fillStyle = hlGrad;
      ctx.beginPath();
      ctx.arc(hlX, hlY, hlR, 0, Math.PI * 2);
      ctx.fill();
    };

    for (const s of puzzle.stones) {
      if (s.x < win.xMin || s.x > win.xMax || s.y < win.yMin || s.y > win.yMax) continue;
      drawStone(boardX + px_(s.x), boardY + py_(s.y), s.color);
    }

    // ── Top-left brand (always Playfair Display) ──
    ctx.fillStyle = "#ffffff";
    ctx.font = `400 28px ${BRAND_FONT}`;
    ctx.fillText("GO-DAILY", 50, 70);

    // ── Top-right verdict (matches Hero title font per locale, white) ──
    const verdict = correct ? t.result.correct : t.result.wrong;
    const verdictFont = getVerdictFont(locale);

    ctx.fillStyle = "#ffffff";
    ctx.font = `700 48px ${verdictFont}`;
    const vw = ctx.measureText(verdict).width;
    const rightX = size - vw - 50;
    ctx.fillText(verdict, rightX, 70);

    // ── Time below verdict, right-aligned ──
    if (typeof elapsedSeconds === "number") {
      const timeText = `${elapsedSeconds}s`;
      ctx.fillStyle = "rgba(255,255,255,0.5)";
      ctx.font = `400 22px ${BRAND_FONT}`;
      const tw = ctx.measureText(timeText).width;
      ctx.fillText(timeText, size - tw - 50, 105);
    }

    // A saved PNG should work as a challenge even without its accompanying message.
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "600 46px system-ui, sans-serif";
    ctx.fillText(prompt, size / 2, 952, 980);
    ctx.fillStyle = "#67efe4";
    ctx.font = "400 29px ui-monospace, monospace";
    ctx.fillText(absoluteUrl(path).replace(/^https?:\/\//, ""), size / 2, 1026, 980);

    return canvas;
  }

  const handleDownload = () => {
    const canvas = drawCard();
    const url = canvas.toDataURL("image/png");
    const a = document.createElement("a");
    a.href = url;
    a.download = `go-daily-${puzzle.id}.png`;
    a.click();
  };

  const handleShare = async () => {
    setSharing(true);
    try {
      const canvas = drawCard();
      const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) {
        setCopyStatus("manual");
        return;
      }
      const file = new File([blob], `go-daily-${puzzle.id}.png`, {
        type: "image/png",
      });
      const shareData: ShareData = {
        files: [file],
        title: "go-daily",
        text: `${prompt} · ${correct ? t.result.correct : t.result.wrong}`,
        url: puzzleUrl,
      };
      const nav = navigator as Navigator & {
        canShare?: (data: ShareData) => boolean;
      };
      if (nav.share && nav.canShare?.(shareData)) {
        await nav.share(shareData);
      } else if (nav.share && (!nav.canShare || nav.canShare({ url: puzzleUrl }))) {
        await nav.share({ title: "go-daily", text: prompt, url: puzzleUrl });
      } else {
        handleDownload();
      }
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) setCopyStatus("manual");
    } finally {
      setSharing(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <button
        type="button"
        onClick={handleDownload}
        className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-ink text-paper text-sm font-medium hover:bg-[color:var(--color-accent)] transition-colors"
      >
        <Download className="h-4 w-4" />
        {t.share.download}
      </button>
      <button
        type="button"
        onClick={handleShare}
        disabled={sharing}
        className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-ink text-paper text-sm font-medium hover:bg-[color:var(--color-accent)] transition-colors disabled:opacity-40"
      >
        <Share2 className="h-4 w-4" />
        {t.share.share}
      </button>
      <button
        type="button"
        onClick={copyLink}
        className="inline-flex items-center gap-2 rounded-full border border-white/20 px-4 py-2 text-sm font-medium text-ink hover:text-accent"
      >
        <Link2 className="h-4 w-4" aria-hidden="true" />
        <span aria-live="polite">{copyStatus === "copied" ? t.share.copied : t.share.copy}</span>
      </button>
      {copyStatus === "manual" && (
        <input
          aria-label={t.share.copy}
          readOnly
          value={puzzleUrl}
          onFocus={(event) => event.currentTarget.select()}
          className="w-full rounded-md border border-white/20 p-2 text-center text-sm text-ink"
        />
      )}
    </div>
  );
}
