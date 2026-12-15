import { getPuzzleById } from "@/content/puzzles.server";
import { isLocale } from "@/lib/i18n/localePath";
import { puzzlePreview } from "@/lib/puzzle/puzzlePreview";

export const runtime = "nodejs";
export const dynamic = "force-static";

// Generate a diagram only when shared. No query data, session or answer
// participates in the render or cache key.
export function generateStaticParams() {
  return [];
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ locale: string; id: string }> },
) {
  const { id, locale } = await params;
  const puzzle = isLocale(locale) && getPuzzleById(id);
  if (!puzzle) return new Response(null, { status: 404 });
  const { boardSize, stones, prompt } = puzzle;
  return puzzlePreview({ boardSize, stones, prompt });
}
