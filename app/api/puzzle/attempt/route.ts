import { getPuzzle } from "@/content/puzzles";
import { apiError, createApiResponse, parseMutationBody } from "@/lib/apiHeaders";
import { judgeMove } from "@/lib/board/judge";
import { checkMove, initialPosition } from "@/lib/board/position";
import { getClientIP } from "@/lib/clientIp";
import { createRevealToken } from "@/lib/puzzle/revealToken";
import { checkRateLimit, createRateLimiter } from "@/lib/rateLimit";
import { PuzzleAttemptRequestSchema } from "@/types/schemas";

export const runtime = "nodejs";

const rateLimiter = createRateLimiter();

export async function POST(request: Request) {
  const rawBody = await parseMutationBody(request);
  if (rawBody instanceof Response) return rawBody;

  const parsed = PuzzleAttemptRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(parsed.error.issues[0]?.message ?? "Invalid request.", 400);
  }

  const { puzzleId, userMove } = parsed.data;
  const ip = getClientIP(request);
  const bucket = `${ip}:puzzle-attempt`;
  const limitRes = await checkRateLimit(
    rateLimiter,
    [bucket, `${bucket}:${puzzleId}`],
    "[puzzle-attempt]",
  );
  if (limitRes) return limitRes;

  const puzzle = await getPuzzle(puzzleId);
  if (!puzzle) return apiError("Unknown puzzleId.", 404);
  if (!checkMove(initialPosition(puzzle), userMove).legal) {
    return apiError("Invalid move.", 400);
  }

  const correct = judgeMove(puzzle, userMove);
  const revealToken = createRevealToken({ puzzleId, userMove });

  return createApiResponse({
    puzzleId,
    userMove,
    correct,
    revealToken,
  });
}
