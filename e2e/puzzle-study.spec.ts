import { expect, test, type Page } from "@playwright/test";

test.use({
  hasTouch: true,
  isMobile: true,
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
});

async function tapCorner(page: Page, across: number, x: number, y: number) {
  const board = page.locator("canvas").first();
  await board.scrollIntoViewIfNeeded();
  const box = await board.boundingBox();
  if (!box) throw new Error("Missing board");
  // The first intersection must leave space for the ring around a stone.
  const pad = Math.max(
    box.width * 0.06,
    (0.46 * box.width + 6 * (across - 1)) / (across - 1 + 0.92),
  );
  const step = (box.width - 2 * pad) / (across - 1);
  await board.tap({ position: { x: pad + step * (x - 1), y: pad + step * (y - 1) } });
}

async function fits(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
}

test("a film visitor can test White's capture, compare, undo and solve the identical puzzle", async ({
  page,
}) => {
  const calls: string[] = [];
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (req.method() === "POST" && path.startsWith("/api/puzzle/")) calls.push(path);
  });
  await page.goto("/en/puzzles/p-00003?via=youtube");
  await expect(page.getByRole("heading", { name: "Black to play and live" })).toBeVisible();
  await fits(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(button("Zoom in")).toBeVisible();
  if (process.env.PUZZLE_SNAPSHOTS) await page.screenshot({ path: "test-results/film-entry.png" });
  await button("Zoom in").tap();
  await tapCorner(page, 8, 2, 1);
  await expect(page.getByRole("status").filter({ hasText: "(2,1)" })).toBeVisible();
  if (process.env.PUZZLE_SNAPSHOTS)
    await page.screenshot({ path: "test-results/film-selected.png" });
  await button("Confirm move").tap();
  await expect(page).toHaveURL(/\/en\/result\?id=p-00003$/);
  await expect(page.getByText("Not quite", { exact: true })).toBeVisible();
  await expect(button("Play solution")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Answer explanation" })).toHaveCount(0);
  if (process.env.PUZZLE_SNAPSHOTS) await page.screenshot({ path: "test-results/film-result.png" });
  await button("Zoom in").tap();
  await button("Try a reply").tap();
  await expect(button("Show sample reply")).toHaveCount(0);
  await expect(page.getByText("White to play", { exact: true })).toBeVisible();
  await tapCorner(page, 8, 5, 2);
  await expect(page.getByText(/Captured 1/)).toBeVisible();
  if (process.env.PUZZLE_SNAPSHOTS)
    await page.screenshot({ path: "test-results/film-capture.png" });
  await button("Play solution").tap();
  await expect(page.getByRole("heading", { name: "Answer explanation" })).toBeVisible();
  await button("Back to my line").tap();
  await expect(page.getByText(/Captured 1/)).toBeVisible();
  await button("Undo").tap();
  await expect(page.getByText("White to play", { exact: true })).toBeVisible();
  await button("Exit practice").tap();
  await fits(page);
  expect(calls).toEqual(["/api/puzzle/attempt", "/api/puzzle/reveal"]);
  await page.getByRole("link", { name: "Try again", exact: true }).tap();
  await expect(page).toHaveURL(/\/en\/puzzles\/p-00003$/);
  await button("Zoom in").tap();
  await tapCorner(page, 8, 5, 2);
  await button("Confirm move").tap();
  await expect(page.getByText("Correct!", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Answer explanation" })).toBeVisible();
  await expect(page.getByText("1 correct · 1 wrong overall")).toBeVisible();
  await page.goto("/en/review");
  await expect(page.getByText("No mistakes to review — keep it up!").first()).toBeVisible();
  await expect(page.locator('a[href$="/puzzles/p-00003"]')).toHaveCount(0);
});

test("a matched mistake shows the reference reply and preserves the original capture", async ({
  page,
}) => {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const coachRequests: string[] = [];
  await page.route("**/api/coach", (route) => {
    coachRequests.push(route.request().method());
    return route.fulfill({ json: { usage: { dailyRemaining: 3, monthlyRemaining: 5 } } });
  });
  await page.goto("/en/puzzles/p-00004?via=reddit");
  await button("Zoom in").tap();
  await tapCorner(page, 7, 2, 1);
  await button("Confirm move").tap();
  await expect(page.getByText(/Captured 1/)).toBeVisible();
  await button("Try a reply").tap();
  await button("Show sample reply").tap();
  await expect(page.getByRole("status").filter({ hasText: /Sample reply.*\(4,1\)/ })).toBeVisible();
  await button("Undo").tap();
  await expect(page.getByText(/Captured 1/)).toBeVisible();
  const coach = button("Ask the coach");
  await expect(coach).toHaveAttribute("aria-expanded", "false");
  expect(coachRequests).toEqual([]);
  await coach.tap();
  await expect.poll(() => coachRequests).toEqual(["GET"]);
  const draft = page.getByPlaceholder("Ask the coach…");
  await draft.fill("Where does White play?");
  await coach.tap();
  await expect(draft).toBeHidden();
  await coach.tap();
  await expect(draft).toHaveValue("Where does White play?");
  expect(coachRequests).toEqual(["GET"]);
});

test("a guest can study a move without local storage and sees the storage limit", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Storage disabled", "SecurityError");
      },
    });
  });
  await page.goto("/en/puzzles/p-00003");
  await page.getByRole("button", { name: "Zoom in" }).tap();
  await tapCorner(page, 8, 2, 1);
  await page.getByRole("button", { name: "Confirm move" }).tap();
  await expect(page.getByText("Not quite", { exact: true })).toBeVisible();
  await expect(page.getByText(/Local storage is unavailable/)).toBeVisible();
  await expect(page.getByText(/Guest progress is saved/)).toHaveCount(0);
  const play = page.getByRole("button", { name: "Play solution" });
  await expect(play).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(play).toBeVisible();
  await play.tap();
  await expect(page.getByRole("heading", { name: "Answer explanation" })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(play).toBeVisible();
  await page.reload();
  await expect(page.getByRole("link", { name: "Play this puzzle" })).toBeVisible();
});

test("a result without a move offers the position, never an invented loss", async ({ page }) => {
  await page.goto("/en/result?id=p-00003");
  await expect(page.getByRole("link", { name: "Play this puzzle" })).toHaveAttribute(
    "href",
    "/en/puzzles/p-00003",
  );
  await expect(page.getByText("Not quite", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Loading the puzzle explanation/)).toHaveCount(0);
});

for (const [locale, zoom, submit] of [
  ["en", "Zoom in", "Confirm move"],
  ["zh", "放大局部", "确认落子"],
  ["ja", "部分拡大", "着手確定"],
  ["ko", "부분 확대", "착수 확인"],
]) {
  test(`the ${locale} film link opens a playable board on small screens`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(`/${locale}/about#ai-and-practice`);
    const section = page.locator("#ai-and-practice");
    await expect(section.locator('a[href*="youtube.com/watch"]')).toHaveAttribute(
      "href",
      "https://www.youtube.com/watch?v=nzwg5MhlTFU",
    );
    await section.locator(`a[href="/${locale}/puzzles/p-00003"]`).click();
    const button = page.getByRole("button", { name: submit, exact: true });
    await expect(button).toBeDisabled();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const y = () => button.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    const before = await y();
    await page.getByRole("button", { name: zoom, exact: true }).tap();
    await tapCorner(page, 8, 5, 2);
    await expect(page.getByRole("status").filter({ hasText: "(5,2)" })).toBeVisible();
    await expect(button).toBeEnabled();
    expect(Math.abs((await y()) - before)).toBeLessThan(1);
    await fits(page);
  });
}
