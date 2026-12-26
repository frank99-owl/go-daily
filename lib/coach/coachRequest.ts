import type { z } from "zod";

import type { CoachRequestSchema } from "@/types/schemas";

export const COACH_MAX_BODY_BYTES = 8 * 1024;
export const COACH_MAX_HISTORY = 6;
export const COACH_MAX_CONTENT_LENGTH = 8_000;

/** Keep complete recent turns and the current question. Never truncate the question. */
export function prepareCoachRequest({
  history,
  ...context
}: z.infer<typeof CoachRequestSchema>): string | null {
  const recent = history.slice(-COACH_MAX_HISTORY);
  const question = recent.at(-1);
  if (question?.role !== "user" || question.content.length > COACH_MAX_CONTENT_LENGTH) return null;

  const selected = [question];
  for (let i = recent.length - 2; i > 0; i--) {
    const prompt = recent[i - 1];
    const answer = recent[i];
    if (prompt.role !== "user" || answer.role !== "assistant") continue;
    if (Math.max(prompt.content.length, answer.content.length) > COACH_MAX_CONTENT_LENGTH) break;
    selected.unshift(prompt, answer);
    i--;
  }

  const encoder = new TextEncoder();
  while (selected.length) {
    // Measure exactly what fetch sends, including JSON escapes and the envelope.
    const body = JSON.stringify({ ...context, history: selected });
    if (encoder.encode(body).byteLength <= COACH_MAX_BODY_BYTES) return body;
    selected.splice(0, 2);
  }
  return null;
}
