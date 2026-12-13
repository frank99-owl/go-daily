"use client";

import { ArrowRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { LocalizedLink } from "@/components/LocalizedLink";
import { todayLocalKey } from "@/lib/dateUtils";
import type { ViewerPlan } from "@/lib/entitlements";
import { useLocale } from "@/lib/i18n/i18n";
import { localized } from "@/lib/i18n/localized";
import { track } from "@/lib/posthog/events";
import { buildReviewQueue, type ReviewListItem } from "@/lib/puzzle/reviewQueue";
import type { ReviewSrsItem } from "@/lib/puzzle/reviewSrs";
import { loadAttempts } from "@/lib/storage/storage";
import type { AttemptRecord, PuzzleSummary, PuzzleTag } from "@/types";

const emptyCards: ReviewSrsItem[] = [];
const pageSize = 24;

export function ReviewClient({
  summaries,
  viewerPlan = "guest",
  srsItems = emptyCards,
  freeLimit = 20,
  now,
  reviewDay,
  timeZone,
}: {
  summaries: PuzzleSummary[];
  viewerPlan?: ViewerPlan;
  srsItems?: ReviewSrsItem[];
  freeLimit?: number;
  now?: Date;
  reviewDay?: string;
  timeZone?: string;
}) {
  const { t, locale } = useLocale();
  const [attempts, setAttempts] = useState<AttemptRecord[] | null>(null);
  const [topic, setTopic] = useState<PuzzleTag | null>(null);
  const [shown, setShown] = useState(pageSize);
  const isSrsMode = viewerPlan === "pro";
  const day = reviewDay ?? todayLocalKey(now);
  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone }),
    [locale, timeZone],
  );
  const ready = isSrsMode || attempts !== null;

  useEffect(() => {
    if (isSrsMode) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAttempts(loadAttempts());
  }, [isSrsMode]);

  const queue = useMemo(
    () =>
      buildReviewQueue({
        summaries,
        attempts: attempts ?? [],
        due: isSrsMode ? srsItems : undefined,
        limit: viewerPlan === "free" ? freeLimit : undefined,
        day,
      }),
    [summaries, attempts, isSrsMode, srsItems, viewerPlan, freeLimit, day],
  );
  const focusTag = queue.focus?.puzzle.tag;
  const selected = queue.topics.some(([tag]) => tag === topic) ? topic : null;
  const filtered = selected
    ? queue.visible.filter((item) => item.puzzle.tag === selected)
    : queue.visible;
  const first = selected ? filtered[0] : queue.focus;
  const copy = t.review.insights;

  useEffect(() => {
    if (!ready) return;
    track("review_page_viewed", {
      locale,
      source: "review",
      plan: viewerPlan,
      result: queue.total > 0 ? "has_items" : "empty",
    });
    track("review_recommendation_viewed", {
      locale,
      source: "review",
      recommendationType: isSrsMode ? "srs" : "review",
      ...(focusTag ? { tag: focusTag } : {}),
    });
  }, [focusTag, isSrsMode, locale, ready, queue.total, viewerPlan]);

  function trackOpen({ puzzle }: ReviewListItem) {
    track("review_item_opened", {
      locale,
      source: "review",
      plan: viewerPlan,
      tag: puzzle.tag,
      difficulty: puzzle.difficulty,
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <header className="space-y-1">
        <h1 className="font-[family-name:var(--font-display)] text-2xl text-white sm:text-3xl">
          {t.review.title}
        </h1>
        <p className="text-sm text-white/60">
          {isSrsMode ? t.review.srsSubtitle : t.review.subtitle}
        </p>
      </header>

      {ready && (
        <section className="relative isolate overflow-hidden rounded-2xl border border-accent/20 bg-accent/[0.045] p-5 sm:p-7">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 -z-10 w-72 opacity-20 [background-image:linear-gradient(var(--color-board-2)_1px,transparent_1px),linear-gradient(90deg,var(--color-board-2)_1px,transparent_1px)] [background-size:24px_24px] [mask-image:linear-gradient(90deg,transparent,black)]"
          />
          <h2 className="text-xs font-semibold uppercase tracking-[0.15em] text-accent">
            {copy.title}
          </h2>
          <div className="mt-4 grid gap-5 sm:grid-cols-[1fr_auto] sm:items-center">
            <div className="space-y-4">
              <p
                aria-live="polite"
                className="text-lg font-medium leading-snug text-white sm:text-xl"
              >
                {first
                  ? (isSrsMode ? copy.focusDue : copy.focusWithTag).replace(
                      "{{tag}}",
                      t.tags[first.puzzle.tag],
                    )
                  : isSrsMode
                    ? t.review.emptySrs
                    : t.review.empty}
              </p>
              <LocalizedLink
                href={first ? puzzleHref(first) : "/today"}
                onClick={() => first && trackOpen(first)}
                className="inline-flex min-h-11 items-center gap-3 rounded-full bg-accent px-5 text-sm font-semibold text-black transition-opacity hover:opacity-85"
              >
                {first ? copy.start : t.nav.today}
                <ArrowRight aria-hidden="true" size={16} />
              </LocalizedLink>
            </div>
            <dl className="grid grid-cols-2 divide-x divide-white/15 text-center sm:min-w-56">
              <Metric label={copy.dueNow} value={queue.total} />
              <Metric
                label={isSrsMode ? copy.backlog : copy.cleared}
                value={isSrsMode ? queue.overdue : queue.cleared}
              />
            </dl>
          </div>
        </section>
      )}

      {queue.hidden > 0 && (
        <div className="flex flex-col gap-3 text-sm text-white/65 sm:flex-row sm:items-center sm:justify-between">
          <p>
            {t.review.freeLimitNotice
              .replace("{{limit}}", String(freeLimit))
              .replace("{{count}}", String(queue.hidden))}
          </p>
          <LocalizedLink href="/pricing" className="shrink-0 text-accent hover:underline">
            {t.review.freeLimitCta}
          </LocalizedLink>
        </div>
      )}

      {queue.visible.length > 0 && (
        <section className="space-y-4">
          <div role="group" aria-label={t.puzzles.filterTag} className="flex flex-wrap gap-2">
            {([[null, queue.visible.length], ...queue.topics] as const).map(([tag, count]) => (
              <button
                key={tag ?? "all"}
                type="button"
                aria-pressed={selected === tag}
                onClick={() => {
                  setTopic(tag);
                  setShown(pageSize);
                }}
                className="inline-flex min-h-10 items-center gap-2 rounded-full border border-white/15 px-3.5 text-sm text-white/70 transition-colors hover:border-white/40 aria-pressed:border-accent/50 aria-pressed:bg-accent/10 aria-pressed:text-accent"
              >
                {tag ? t.tags[tag] : t.puzzles.all}
                <span className="text-xs tabular-nums opacity-80">{count}</span>
              </button>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.slice(0, shown).map((item) => (
              <ReviewCard
                key={item.puzzle.id}
                item={item}
                dateFormatter={dateFormatter}
                onOpen={() => trackOpen(item)}
              />
            ))}
          </div>
          {filtered.length > shown && (
            <button
              type="button"
              onClick={() => setShown((n) => n + pageSize)}
              className="w-full rounded-xl border border-white/15 py-3 text-sm text-white/75 hover:bg-white/5"
            >
              {copy.more}
            </button>
          )}
        </section>
      )}
    </div>
  );
}

function puzzleHref(item: ReviewListItem) {
  return `/puzzles/${encodeURIComponent(item.puzzle.id)}`;
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col-reverse gap-1 px-4">
      <dt className="text-xs text-white/65">{label}</dt>
      <dd className="font-[family-name:var(--font-headline)] text-3xl tabular-nums text-white">
        {value}
      </dd>
    </div>
  );
}

function ReviewCard({
  item,
  onOpen,
  dateFormatter,
}: {
  item: ReviewListItem;
  onOpen: () => void;
  dateFormatter: Intl.DateTimeFormat;
}) {
  const { t, locale } = useLocale();
  const { puzzle, lastMs, attemptCount } = item;
  const date = lastMs ? dateFormatter.format(lastMs) : "";
  return (
    <LocalizedLink
      href={puzzleHref(item)}
      onClick={onOpen}
      prefetch={false}
      className="group flex flex-col gap-3 rounded-xl border border-white/10 bg-white/[0.04] p-4 transition-colors hover:border-accent/40 hover:bg-white/[0.07]"
    >
      <div className="flex flex-wrap items-center gap-2 text-xs text-white/65">
        <span>{t.tags[puzzle.tag]}</span>
        <span
          aria-label={`${t.home.difficulty} ${puzzle.difficulty}/5`}
          className="tracking-wide text-accent/80"
        >
          {"★".repeat(puzzle.difficulty)}
          <span className="text-white/20">{"★".repeat(5 - puzzle.difficulty)}</span>
        </span>
        <span className="text-white/55">{t.puzzles.boardSize[puzzle.boardSize]}</span>
        <span className="ml-auto font-mono text-white/55">{puzzle.id}</span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-medium text-white">{localized(puzzle.prompt, locale)}</h3>
        <ArrowRight
          aria-hidden="true"
          size={16}
          className="shrink-0 text-white/50 group-hover:text-accent"
        />
      </div>
      <div className="mt-auto flex flex-wrap justify-between gap-1 text-xs text-white/55">
        {date && <span>{t.review.lastAttempted.replace("{{date}}", date)}</span>}
        <span>{t.review.attemptCount.replace("{{count}}", String(attemptCount))}</span>
      </div>
    </LocalizedLink>
  );
}
