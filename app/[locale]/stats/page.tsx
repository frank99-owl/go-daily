import { Metadata } from "next";

import { getAllSummaries } from "@/content/puzzleSummaries";
import { getMessages, publicPageMetadata } from "@/lib/i18n/metadata";
import type { Locale } from "@/types";

import { StatsClient } from "./StatsClient";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: Locale }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = getMessages(locale);
  return publicPageMetadata(locale, "/stats", t.metadata.stats);
}

export default async function StatsPage() {
  const summaries = await getAllSummaries();

  return (
    <div className="mx-auto max-w-4xl px-4 sm:px-6 pt-20 pb-8 sm:pt-24 sm:pb-12">
      <StatsClient summaries={summaries} />
    </div>
  );
}
