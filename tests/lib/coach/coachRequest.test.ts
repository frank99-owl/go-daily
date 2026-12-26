// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  COACH_MAX_BODY_BYTES,
  COACH_MAX_HISTORY,
  prepareCoachRequest,
} from "@/lib/coach/coachRequest";
import type { CoachMessage } from "@/types";

const context = {
  puzzleId: "fixture",
  locale: "zh",
  personaId: "still-water",
  userMove: { x: 3, y: 3 },
} as const;

const ask = (content: string): CoachMessage => ({ role: "user", content, ts: 1 });
const reply = (content: string): CoachMessage => ({ role: "assistant", content, ts: 2 });

function prepare(...history: CoachMessage[]) {
  return prepareCoachRequest({ ...context, history });
}

describe("prepareCoachRequest", () => {
  it("keeps the newest complete turns under the server message cap", () => {
    const history = [ask("1"), reply("a"), ask("2"), reply("b"), ask("3"), reply("c"), ask("4")];
    const body = prepare(...history);
    expect(JSON.parse(body!)).toEqual({ ...context, history: history.slice(2) });
    expect(JSON.parse(body!).history.length).toBeLessThanOrEqual(COACH_MAX_HISTORY);
    expect(history).toHaveLength(7);
  });

  it("counts multibyte text and JSON escapes and drops whole turns, never half a pair", () => {
    const older = [ask("older"), reply("棋".repeat(1700))];
    const newest = [ask("newer"), reply("\n".repeat(1800)), ask("now")];
    const full = JSON.stringify({ ...context, history: [...older, ...newest] });
    expect(full.length).toBeLessThan(COACH_MAX_BODY_BYTES);
    expect(Buffer.byteLength(full)).toBeGreaterThan(COACH_MAX_BODY_BYTES);
    const body = prepare(...older, ...newest)!;
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(COACH_MAX_BODY_BYTES);
    expect(JSON.parse(body).history).toEqual(newest);
  });

  it("preserves a current question even when the latest answer alone exceeds the budget", () => {
    const current = ask("now");
    const body = prepare(ask("prior"), reply("棋".repeat(3000)), current);
    expect(JSON.parse(body!).history).toEqual([current]);
  });

  it("accepts exactly 8 KiB and rejects a single question one byte over", () => {
    const base = "棋".repeat(1800);
    const spare = 8192 - Buffer.byteLength(prepare(ask(base))!);
    const exact = base + "a".repeat(spare);
    expect(Buffer.byteLength(prepare(ask(exact))!)).toBe(8192);
    expect(prepare(ask(exact + "a"))).toBeNull();
  });

  it("rejects a question beyond the schema ceiling even if its JSON fits in 8 KiB", () => {
    const question = ask("a".repeat(8001));
    expect(Buffer.byteLength(JSON.stringify({ ...context, history: [question] }))).toBeLessThan(
      8192,
    );
    expect(prepare(question)).toBeNull();
  });

  it("skips unanswered questions and refuses a request without a current user question", () => {
    const body = prepare(ask("failed"), ask("current"));
    expect(JSON.parse(body!).history).toEqual([ask("current")]);
    expect(prepare()).toBeNull();
    expect(prepare(ask("old"), reply("answer"))).toBeNull();
  });
});
