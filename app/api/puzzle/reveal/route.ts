import { getPuzzle } from "@/content/puzzles";
import { apiError, createApiResponse, parseMutationBody } from "@/lib/apiHeaders";
import { coordEquals } from "@/lib/board/board";
import { getClientIP } from "@/lib/clientIp";
import { getCoachAccess } from "@/lib/coach/coachAccess";
import { verifyRevealToken } from "@/lib/puzzle/revealToken";
import { checkRateLimit, createRateLimiter } from "@/lib/rateLimit";
import { PuzzleRevealRequestSchema } from "@/types/schemas";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 3 * 1024;
const rateLimiter = createRateLimiter();

export async function POST(request: Request) {
  const rawBody = await parseMutationBody(request, MAX_BODY_BYTES);
  if (rawBody instanceof Response) return rawBody;

  const parsed = PuzzleRevealRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(parsed.error.issues[0]?.message ?? "Invalid request.", 400);
  }

  const { puzzleId, revealToken } = parsed.data;
  const ip = getClientIP(request);
  const bucket = `${ip}:puzzle-reveal`;
  const limitRes = await checkRateLimit(
    rateLimiter,
    [bucket, `${bucket}:${puzzleId}`],
    "[puzzle-reveal]",
  );
  if (limitRes) return limitRes;

  const tokenResult = verifyRevealToken({ token: revealToken, puzzleId });
  if (!tokenResult.ok) {
    return apiError("Invalid reveal token.", 401);
  }

  const puzzle = await getPuzzle(puzzleId);
  if (!puzzle) return apiError("Unknown puzzleId.", 404);

  // Only the verified attempt can select a line. The rest of the branch
  // library, notes, and quarantined content never enter this response.
  const move = tokenResult.payload.userMove;
  const match =
    move && puzzle.wrongBranches?.find((branch) => coordEquals(branch.userWrongMove, move));
  const reply =
    match && getCoachAccess(puzzle).capabilities.fullCoach
      ? { from: move, move: match.refutation[0] }
      : undefined;
  return createApiResponse({
    correct: puzzle.correct,
    solutionNote: puzzle.solutionNote,
    solutionSequence: puzzle.solutionSequence,
    reply,
  });
}
