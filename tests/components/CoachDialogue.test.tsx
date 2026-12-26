import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";

import { CoachDialogue } from "@/components/CoachDialogue";
import { COACH_MAX_BODY_BYTES } from "@/lib/coach/coachRequest";
import { LocaleProvider } from "@/lib/i18n/i18n";
import type { CoachMessage, Locale } from "@/types";

const trackMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/posthog/events", () => ({
  track: trackMock,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/zh/result",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const auth = vi.hoisted(() => ({
  user: { id: "test-user" } as { id: string } | null,
  loading: false,
  error: null as Error | null,
}));
vi.mock("@/lib/auth/auth", () => ({ useCurrentUser: () => auth }));

vi.mock("@/lib/auth/deviceId", () => ({
  getOrCreateDeviceId: () => "test-device-id",
}));

function completedStream(reply: string) {
  return new Response(`data: ${JSON.stringify({ delta: reply })}\n\ndata: {"done":true}\n\n`);
}

const coachReadyAccess = {
  available: true,
  reason: "approved" as const,
  contentTier: "coach-ready" as const,
  qualityTier: "coach-ready" as const,
  hasVariationSupport: true,
  capabilities: {
    staticExplanation: true,
    basicCoach: true,
    fullCoach: true,
    variationQuestions: false,
  },
};

const basicExplainedAccess = {
  available: false,
  reason: "restricted" as const,
  contentTier: "basic-explained" as const,
  qualityTier: "explained" as const,
  hasVariationSupport: false,
  capabilities: {
    staticExplanation: true,
    basicCoach: false,
    fullCoach: false,
    variationQuestions: false,
  },
};

const coachEligibleAccess = {
  available: false,
  reason: "restricted" as const,
  contentTier: "coach-eligible" as const,
  qualityTier: "explained" as const,
  hasVariationSupport: false,
  capabilities: {
    staticExplanation: true,
    basicCoach: true,
    fullCoach: false,
    variationQuestions: false,
  },
};

describe("CoachDialogue", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => completedStream("answer")),
    );
    trackMock.mockReset();
    sessionStorage.clear();
  });

  function renderWithLocale() {
    return render(
      <LocaleProvider initialLocale="zh">
        <CoachDialogue puzzleId="test-puzzle" userMove={{ x: 3, y: 3 }} />
      </LocaleProvider>,
    );
  }

  it("renders empty state", () => {
    renderWithLocale();
    expect(screen.getByPlaceholderText(/向 AI 提问/i)).toBeInTheDocument();
  });

  it("renders the coach-ready capability boundary", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              usage: { dailyRemaining: 8, monthlyRemaining: 20 },
            }),
        } as Response),
      ),
    );

    render(
      <LocaleProvider initialLocale="en">
        <CoachDialogue
          puzzleId="test-puzzle"
          userMove={{ x: 3, y: 3 }}
          coachAccess={coachReadyAccess}
        />
      </LocaleProvider>,
    );

    expect(screen.getByText(/Ask about the key move/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /What is the main line after the correct move/ }),
    ).toBeInTheDocument();
  });

  it("shows available quota status without exposing exact limits", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              usage: { dailyRemaining: 8, monthlyRemaining: 20 },
            }),
        } as Response),
      ),
    );

    render(
      <LocaleProvider initialLocale="en">
        <CoachDialogue
          puzzleId="test-puzzle"
          userMove={{ x: 3, y: 3 }}
          coachAccess={coachReadyAccess}
        />
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Coach quota available")).toBeInTheDocument();
    });
    expect(screen.queryByText(/8/)).not.toBeInTheDocument();
    expect(screen.queryByText(/20/)).not.toBeInTheDocument();
  });

  it("shows a restrained unavailable quota status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              usage: { dailyRemaining: 0, monthlyRemaining: 12 },
            }),
        } as Response),
      ),
    );

    render(
      <LocaleProvider initialLocale="en">
        <CoachDialogue
          puzzleId="test-puzzle"
          userMove={{ x: 3, y: 3 }}
          coachAccess={coachReadyAccess}
        />
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Coach temporarily unavailable")).toBeInTheDocument();
    });
    expect(screen.queryByText(/0/)).not.toBeInTheDocument();
    expect(screen.queryByText(/12/)).not.toBeInTheDocument();
  });

  it("keeps basic-explained read-only without full Coach prompts", () => {
    render(
      <LocaleProvider initialLocale="en">
        <CoachDialogue
          puzzleId="test-puzzle"
          userMove={{ x: 3, y: 3 }}
          coachAccess={basicExplainedAccess}
        />
      </LocaleProvider>,
    );

    expect(screen.getByText(/Written solution/)).toBeInTheDocument();
    expect(screen.getByText(/Read the explanation/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /What is the main line after the correct move/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Send/ })).toBeDisabled();
  });

  it("keeps coach-eligible read-only until reviewed lines exist", () => {
    render(
      <LocaleProvider initialLocale="en">
        <CoachDialogue
          puzzleId="test-puzzle"
          userMove={{ x: 3, y: 3 }}
          coachAccess={coachEligibleAccess}
        />
      </LocaleProvider>,
    );

    expect(screen.getByText(/Practice and review/)).toBeInTheDocument();
    expect(screen.getByText(/Try a reply on the board/)).toBeInTheDocument();
    expect(screen.getByText(/What should I focus on in the explanation/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /What is the main line after the correct move/ }),
    ).not.toBeInTheDocument();
  });

  it("sends a message and shows it in the list", async () => {
    renderWithLocale();
    const input = screen.getByPlaceholderText(/向 AI 提问/i);
    const btn = screen.getByText(/发送/i);

    fireEvent.change(input, { target: { value: "为什么这手是对的？" } });
    fireEvent.click(btn);

    await waitFor(() => {
      expect(screen.getByText("为什么这手是对的？")).toBeInTheDocument();
    });
  });

  it("sends the browser device ID for authenticated coach requests", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ delta: "Coach reply" })}\n\n`),
            );
            controller.enqueue(encoder.encode('data: {"done":true}\n\n'));
            controller.close();
          },
        });
        return Promise.resolve({ ok: true, status: 200, body: stream } as Response);
      }),
    );

    renderWithLocale();
    const input = screen.getByPlaceholderText(/向 AI 提问/i);
    const btn = screen.getByText(/发送/i);

    fireEvent.change(input, { target: { value: "设备测试" } });
    fireEvent.click(btn);

    await waitFor(() => {
      expect(fetch).toHaveBeenCalled();
    });

    const init = vi.mocked(fetch).mock.calls[0]?.[1] as RequestInit;
    expect(init.credentials).toBe("include");
    expect(init.cache).toBe("no-store");
    expect(init.headers).toMatchObject({
      "x-go-daily-device-id": "test-device-id",
    });
    expect(init.headers).not.toHaveProperty("x-go-daily-guest-device-id");
  });

  it("shows error when API returns non-ok", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 502,
          json: () => Promise.resolve({ error: "AI 教练暂时不可用" }),
        } as Response),
      ),
    );

    renderWithLocale();
    const input = screen.getByPlaceholderText(/向 AI 提问/i);
    const btn = screen.getByText(/发送/i);

    fireEvent.change(input, { target: { value: "test" } });
    fireEvent.click(btn);

    await waitFor(() => {
      expect(screen.getByText(/AI 教练暂时不可用/)).toBeInTheDocument();
    });
  });

  it("shows pending state while waiting for response", async () => {
    let resolveResponse: (value: Response) => void;
    const responsePromise = new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(() => responsePromise),
    );

    renderWithLocale();
    const input = screen.getByPlaceholderText(/向 AI 提问/i);
    const btn = screen.getByText(/发送/i);

    fireEvent.change(input, { target: { value: "test" } });
    fireEvent.click(btn);

    // Should show pending state immediately
    await waitFor(() => {
      expect(screen.getByText(/思考中/i)).toBeInTheDocument();
    });

    // Resolve the fetch with an SSE stream
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ delta: "这是回复" })}\n\n`));
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ done: true, usage: {} })}\n\n`),
        );
        controller.close();
      },
    });

    resolveResponse!({
      ok: true,
      status: 200,
      body: stream,
    } as Response);

    await waitFor(() => {
      expect(screen.getByText("这是回复")).toBeInTheDocument();
    });
  });

  // The server sends `done`, then holds the connection open while it records
  // analytics. The reply has to be finished at `done`, not at stream close.
  it("finishes the reply at the done event while the server keeps the stream open", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ delta: "这是回复" })}\n\n`));
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ done: true, usage: {} })}\n\n`),
        );
        // Never closed: models the analytics flush still in progress.
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ ok: true, status: 200, body: stream } as Response)),
    );

    renderWithLocale();
    fireEvent.change(screen.getByPlaceholderText(/向 AI 提问/i), { target: { value: "test" } });
    fireEvent.click(screen.getByText(/发送/i));

    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith(
        "coach_response_completed",
        expect.objectContaining({ result: "completed" }),
      );
    });
    expect(screen.getByText("这是回复")).toBeInTheDocument();
    expect(screen.queryByText(/思考中/i)).not.toBeInTheDocument();
  });

  it("disables send button when input is empty", () => {
    renderWithLocale();
    const btn = screen.getByText(/发送/i);
    expect(btn).toBeDisabled();
  });

  it("submits on Enter key", async () => {
    renderWithLocale();
    const input = screen.getByPlaceholderText(/向 AI 提问/i);

    fireEvent.change(input, { target: { value: "Enter test" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });

    await waitFor(() => {
      expect(screen.getByText("Enter test")).toBeInTheDocument();
    });
  });

  it("sends suggested prompts and tracks first coach prompt usage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ delta: "Suggested reply" })}\n\n`),
            );
            // A proxy may remove the final newline, but the terminal event is required.
            controller.enqueue(encoder.encode('data: {"done":true}'));
            controller.close();
          },
        });
        return Promise.resolve({ ok: true, status: 200, body: stream } as Response);
      }),
    );

    render(
      <LocaleProvider initialLocale="zh">
        <CoachDialogue
          puzzleId="test-puzzle"
          userMove={{ x: 3, y: 3 }}
          suggestedPrompts={["为什么我这手不够好？"]}
          suggestedPromptSource="onboarding_result"
        />
      </LocaleProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "为什么我这手不够好？" }));

    await waitFor(() => {
      expect(screen.getByText("Suggested reply")).toBeInTheDocument();
    });

    expect(trackMock).toHaveBeenCalledWith("coach_prompt_clicked", {
      promptKey: "suggested_0",
      locale: "zh",
      source: "onboarding_result",
      contentTier: "coach-ready",
    });
    expect(trackMock).toHaveBeenCalledWith("coach_response_completed", expect.anything());
  });
});

describe("CoachDialogue — error-code routing", () => {
  async function triggerSend() {
    const input = screen.getByPlaceholderText(/向 AI 提问/i);
    fireEvent.change(input, { target: { value: "why?" } });
    const btn = screen.getByText(/发送/i);
    fireEvent.click(btn);
  }

  function renderWithLocale() {
    return render(
      <LocaleProvider initialLocale="zh">
        <CoachDialogue puzzleId="err-puzzle" userMove={{ x: 3, y: 3 }} />
      </LocaleProvider>,
    );
  }

  beforeEach(() => {
    vi.unstubAllGlobals();
    trackMock.mockReset();
    sessionStorage.clear();
  });

  it.each([
    ["coach_unavailable", /这道题暂不提供/],
    ["quota_write_failed", /AI 教练暂时不可用/],
  ] as const)(
    "does not claim a monthly limit or offer an upgrade for %s",
    async (code, message) => {
      vi.stubGlobal("fetch", async () => Response.json({ code }, { status: 403 }));
      renderWithLocale();
      await triggerSend();
      expect(await screen.findByRole("alert")).toHaveTextContent(message);
      expect(screen.queryByRole("link", { name: /升级到 Pro/ })).toBeNull();
    },
  );

  it("links to plan details without assuming a free account for device_limit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 403,
          json: () =>
            Promise.resolve({ code: "device_limit", error: "Free account device limit reached." }),
        } as Response),
      ),
    );

    renderWithLocale();
    await triggerSend();

    await waitFor(() => {
      expect(screen.getByText(/设备名额已满/)).toBeInTheDocument();
    });

    const link = screen.getByRole("link", { name: "查看套餐" });
    expect(link.getAttribute("href")).toBe("/zh/pricing");
    expect(trackMock).toHaveBeenCalledWith("coach_error_shown", {
      locale: "zh",
      source: "composer",
      contentTier: "coach-ready",
      result: "device_limit",
    });
  });

  it("renders the sign-in CTA and fires coach_error_shown for login_required", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 401,
          json: () => Promise.resolve({ code: "login_required", error: "Sign in required." }),
        } as Response),
      ),
    );

    renderWithLocale();
    await triggerSend();

    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith("coach_error_shown", {
        locale: "zh",
        source: "composer",
        contentTier: "coach-ready",
        result: "login_required",
      });
    });

    const link = screen.getByRole("link", { name: /登录后使用 AI 教练/ });
    const href = link.getAttribute("href") ?? "";
    expect(href.startsWith("/zh/login")).toBe(true);
    expect(href).toContain(encodeURIComponent("/zh/result"));
  });

  it("renders the daily-limit CTA for daily_limit_reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 429,
          json: () =>
            Promise.resolve({
              code: "daily_limit_reached",
              error: "Daily AI coach limit reached.",
            }),
        } as Response),
      ),
    );

    renderWithLocale();
    await triggerSend();

    await waitFor(() => {
      expect(screen.getByText(/今天的 AI 教练额度已经用完/)).toBeInTheDocument();
    });

    const link = screen.getByRole("link", { name: /升级到 Pro/ });
    expect(link.getAttribute("href")).toBe("/zh/pricing");
    expect(trackMock).toHaveBeenCalledWith("coach_error_shown", {
      locale: "zh",
      source: "composer",
      contentTier: "coach-ready",
      result: "daily_limit_reached",
    });
  });

  it("renders a generic warning as coach_error_shown for non-limit errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ error: "boom" }),
        } as Response),
      ),
    );

    renderWithLocale();
    await triggerSend();

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("boom");
    });

    expect(trackMock).toHaveBeenCalledWith("coach_error_shown", {
      locale: "zh",
      source: "composer",
      contentTier: "coach-ready",
      result: "generic",
    });
  });

  it("renders the monthly-limit CTA for monthly_limit_reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 429,
          json: () =>
            Promise.resolve({
              code: "monthly_limit_reached",
              error: "Monthly AI coach limit reached.",
            }),
        } as Response),
      ),
    );

    renderWithLocale();
    await triggerSend();

    await waitFor(() => {
      expect(screen.getByText(/本月的 AI 教练额度已经用完/)).toBeInTheDocument();
    });

    expect(trackMock).toHaveBeenCalledWith("coach_error_shown", {
      locale: "zh",
      source: "composer",
      contentTier: "coach-ready",
      result: "monthly_limit_reached",
    });
  });

  it("shows retry button on generic error and re-sends on click", async () => {
    let callCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve({
            ok: false,
            status: 500,
            json: () => Promise.resolve({ error: "Temporary failure" }),
          } as Response);
        }
        // Second call (retry) succeeds
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ delta: "Recovered" })}\n\n`),
            );
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ done: true, usage: {} })}\n\n`),
            );
            controller.close();
          },
        });
        return Promise.resolve({ ok: true, status: 200, body: stream } as Response);
      }),
    );

    renderWithLocale();
    await triggerSend();

    await waitFor(() => {
      expect(screen.getByText("Temporary failure")).toBeInTheDocument();
    });

    const retryBtn = screen.getByRole("button", { name: /重试/ });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByText("Recovered")).toBeInTheDocument();
    });

    expect(callCount).toBe(2);
  });

  it.each([
    ["a truncated reply", 'data: {"delta":"half a move"}\n\n'],
    ["a malformed event", 'data: {"delta":\n\n'],
  ])("offers a retry instead of recording a completed answer for %s", async (_case, body) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body)),
    );
    renderWithLocale();
    await triggerSend();

    expect(await screen.findByRole("alert")).toHaveTextContent(/网络请求失败/);
    if (_case === "a truncated reply") {
      expect(screen.getByText("half a move")).toBeVisible();
      expect(screen.getByRole("alert")).toHaveTextContent(/重新提问会再使用一次额度/);
    }
    expect(screen.getByRole("button", { name: /重试/ })).toBeEnabled();
    expect(trackMock).not.toHaveBeenCalledWith("coach_response_completed", expect.anything());
  });

  it("shows empty reply error when stream finishes with no content", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ done: true, usage: {} })}\n\n`),
            );
            controller.close();
          },
        });
        return Promise.resolve({ ok: true, status: 200, body: stream } as Response);
      }),
    );

    renderWithLocale();
    await triggerSend();

    await waitFor(() => {
      expect(screen.getByText(/空回复/)).toBeInTheDocument();
    });
  });

  it("handles SSE timeout error event", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: "timeout" })}\n\n`));
            controller.close();
          },
        });
        return Promise.resolve({ ok: true, status: 200, body: stream } as Response);
      }),
    );

    renderWithLocale();
    await triggerSend();

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/响应超时/);
    });
  });
});

describe("CoachDialogue session boundaries", () => {
  const saved = new Map<string, string>();
  const read = vi.fn((key: string) => saved.get(key) ?? null);
  const write = vi.fn((key: string, value: string) => saved.set(key, value));
  const request = vi.fn<typeof fetch>();
  const legacyKey = "go-daily.coach.fixture.zh.still-water";

  function dialogue(puzzleId = "fixture", locale: Locale = "zh") {
    return (
      <LocaleProvider initialLocale={locale}>
        <CoachDialogue puzzleId={puzzleId} userMove={{ x: 3, y: 3 }} />
      </LocaleProvider>
    );
  }

  function submit(text: string) {
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: text } });
    fireEvent.keyDown(input, { key: "Enter" });
  }

  function posted(index: number) {
    return JSON.parse(String(request.mock.calls[index][1]?.body)) as { history: CoachMessage[] };
  }

  beforeEach(() => {
    vi.unstubAllGlobals();
    auth.user = { id: "viewer-a" };
    auth.loading = false;
    auth.error = null;
    saved.clear();
    read.mockClear();
    write.mockClear();
    trackMock.mockReset();
    request.mockReset().mockImplementation(async () => completedStream("answer"));
    vi.stubGlobal("sessionStorage", { getItem: read, setItem: write });
    vi.stubGlobal("fetch", request);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    auth.user = { id: "test-user" };
    auth.loading = false;
    auth.error = null;
  });

  it("waits for a resolved session and never reads or reassigns an unowned conversation", () => {
    const legacy = JSON.stringify([
      { role: "user", content: "legacy", ts: 1 },
      { role: "assistant", content: "legacy answer", ts: 2 },
    ]);
    saved.set(legacyKey, legacy);
    auth.loading = true;
    auth.user = null;
    const { rerender } = render(dialogue());
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();

    auth.loading = false;
    rerender(dialogue());
    expect(screen.getByRole("textbox")).toBeEnabled();
    expect(screen.queryByText("legacy")).toBeNull();
    expect(read).not.toHaveBeenCalledWith(legacyKey);
    expect(write).not.toHaveBeenCalled();
    expect(saved.get(legacyKey)).toBe(legacy);
  });

  it("keeps an unavailable auth session in memory without mixing it with a known guest", async () => {
    auth.user = null;
    auth.error = new Error("auth unavailable");
    const { rerender } = render(dialogue());
    submit("in memory");
    await screen.findByText("answer");
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    auth.error = null;
    rerender(dialogue());
    expect(screen.queryByText("in memory")).toBeNull();
    submit("guest");
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(posted(1).history.map((m) => m.content)).toEqual(["guest"]);
  });

  it("isolates display, drafts, stored turns and outgoing prompts across two accounts and a guest", async () => {
    const { rerender } = render(dialogue());
    submit("question A");
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "draft A" } });

    auth.user = { id: "viewer-b" };
    rerender(dialogue());
    expect(screen.queryByText("question A")).toBeNull();
    expect(screen.getByRole("textbox")).toHaveValue("");
    submit("question B");
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(posted(1).history.map((m) => m.content)).toEqual(["question B"]);

    auth.user = null;
    rerender(dialogue());
    expect(screen.queryByText("question B")).toBeNull();
    submit("guest question");
    await waitFor(() => expect(write).toHaveBeenCalledTimes(3));
    expect(posted(2).history.map((m) => m.content)).toEqual(["guest question"]);
    expect(request.mock.calls[2][1]?.headers).toEqual(
      expect.objectContaining({ "x-go-daily-guest-device-id": "test-device-id" }),
    );
    expect(saved.size).toBe(3);

    auth.user = { id: "viewer-a" };
    rerender(dialogue());
    expect(screen.getByText("question A")).toBeInTheDocument();
    expect(screen.queryByText("question B")).toBeNull();
    expect(screen.queryByText("guest question")).toBeNull();
    expect(write).toHaveBeenCalledTimes(3);
    submit("follow-up");
    await waitFor(() => expect(write).toHaveBeenCalledTimes(4));
    expect(posted(3).history.map((m) => m.content)).toEqual(["question A", "answer", "follow-up"]);
  });

  it.each(["viewer", "puzzle", "locale", "mentor"])(
    "cancels the old reader on a %s switch",
    async (kind) => {
      const cancelled = vi.fn();
      request.mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('data: {"delta":"unfinished"}\n\n'));
            },
            cancel: cancelled,
          }),
        ),
      );
      const { rerender } = render(dialogue());
      submit("first prompt");
      expect(await screen.findByText("unfinished")).toBeInTheDocument();
      if (kind === "viewer") {
        auth.user = { id: "viewer-b" };
        rerender(dialogue());
      } else if (kind === "puzzle") {
        rerender(dialogue("other"));
      } else if (kind === "locale") {
        rerender(dialogue("fixture", "en"));
      } else {
        const selector = screen.getByRole("button", { name: /选择你的导师/ });
        expect(selector).toHaveAccessibleName(
          expect.stringContaining(selector.querySelector("span")!.textContent!),
        );
        fireEvent.click(selector);
        expect(screen.getByRole("button", { pressed: true })).toHaveFocus();
        fireEvent.click(screen.getByRole("button", { name: /疾风/ }));
        expect(selector).toHaveFocus();
      }

      await waitFor(() => expect(screen.getByRole("textbox")).toBeEnabled());
      expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(cancelled).toHaveBeenCalledOnce();
      expect(screen.queryByText("unfinished")).toBeNull();
      expect(screen.queryByText("first prompt")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(write).not.toHaveBeenCalled();
      expect(trackMock).not.toHaveBeenCalledWith("coach_response_completed", expect.anything());

      submit("next prompt");
      await waitFor(() => expect(write).toHaveBeenCalledOnce());
      expect(posted(1).history.map((m) => m.content)).toEqual(["next prompt"]);
      expect(request).toHaveBeenCalledTimes(2);
    },
  );

  it("discards a late completed response even if fetch ignored the old abort signal", async () => {
    const late = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(late.promise);
    const { rerender } = render(dialogue());
    submit("A");
    auth.user = { id: "viewer-b" };
    rerender(dialogue());
    await act(async () => late.resolve(completedStream("late reply")));
    expect(write).not.toHaveBeenCalled();
    expect(trackMock).not.toHaveBeenCalledWith("coach_response_completed", expect.anything());
    expect(screen.queryByText("late reply")).toBeNull();
    expect(request).toHaveBeenCalledOnce();
  });

  it("trims long POSTs without shortening the visible or restored conversation", async () => {
    const longReply = "棋".repeat(1700);
    request.mockImplementation(async () => completedStream(longReply));
    const { unmount } = render(dialogue());
    for (let i = 1; i <= 4; i++) {
      submit("prompt " + i);
      await waitFor(() => expect(write).toHaveBeenCalledTimes(i));
    }
    expect(posted(3).history.map((m) => m.content)).toEqual(["prompt 3", longReply, "prompt 4"]);
    for (const [, init] of request.mock.calls) {
      expect(new TextEncoder().encode(String(init?.body)).byteLength).toBeLessThanOrEqual(
        COACH_MAX_BODY_BYTES,
      );
    }
    unmount();
    render(dialogue());
    expect(screen.getByText("prompt 1")).toBeInTheDocument();
    expect(screen.getAllByText(longReply)).toHaveLength(4);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("leaves an oversized single question editable and sends only its replacement", async () => {
    render(dialogue());
    const question = "棋".repeat(3000);
    submit(question);
    expect(await screen.findByRole("alert")).toHaveTextContent(/消息太长/);
    expect(screen.getByRole("textbox")).toHaveValue(question);
    expect(screen.queryByRole("button", { name: /重试/ })).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    submit("replacement");
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(posted(0).history.map((m) => m.content)).toEqual(["replacement"]);
  });

  it("keeps a failed prompt out of later exchanges and restored history", async () => {
    request.mockResolvedValueOnce(new Response('data: {"delta":"incomplete"}\n\n'));
    const { unmount } = render(dialogue());
    submit("failed");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(write).not.toHaveBeenCalled();
    submit("replacement");
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(posted(1).history.map((m) => m.content)).toEqual(["replacement"]);
    unmount();
    render(dialogue());
    expect(screen.queryByText("failed")).toBeNull();
    expect(screen.queryByText("incomplete")).toBeNull();
    expect(screen.getByText("replacement")).toBeInTheDocument();
  });

  it("returns a refused manual retry to the composer and never retries it automatically", async () => {
    request
      .mockResolvedValueOnce(new Response('data: {"delta":"part"}\n\n'))
      .mockResolvedValueOnce(new Response(null, { status: 413 }));
    render(dialogue());
    submit("edit this");
    const retry = await screen.findByRole("button", { name: /重试/ });
    expect(request).toHaveBeenCalledOnce();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue("edit this"));
    expect(screen.queryByRole("button", { name: /重试/ })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(/消息太长/);
    expect(write).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("accepts a split UTF-8 character and preserves the active stream on a session refresh", async () => {
    const bytes = new TextEncoder().encode('data: {"delta":"棋"}\r\n\r\ndata: {"done":true}');
    const split = bytes.findIndex((byte) => byte > 127) + 1;
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    request.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            stream = controller;
            controller.enqueue(bytes.slice(0, split));
          },
        }),
      ),
    );
    const { rerender } = render(dialogue());
    submit("utf8");
    auth.user = { id: "viewer-a" };
    rerender(dialogue());
    stream.enqueue(bytes.slice(split));
    stream.close();
    expect(await screen.findByText("棋")).toBeInTheDocument();
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(false);
    expect(write).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
  });

  it.each(['{"delta":', '{"delta":42}', '{"done":"true"}', "{}"])(
    "cancels an open reader on a malformed event %s without another POST",
    async (event) => {
      const cancelled = vi.fn();
      request.mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("data: " + event + "\n\n"));
            },
            cancel: cancelled,
          }),
        ),
      );
      render(dialogue());
      submit("broken stream");
      expect(await screen.findByRole("alert")).toHaveTextContent(/网络请求失败/);
      expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(cancelled).toHaveBeenCalledOnce();
      expect(request).toHaveBeenCalledOnce();
      expect(write).not.toHaveBeenCalled();
      expect(trackMock).not.toHaveBeenCalledWith("coach_response_completed", expect.anything());
    },
  );
});
