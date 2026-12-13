import { expect, test } from "@playwright/test";

test("a later miss reopens a puzzle from Stats and topic filters choose the next board", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const key = "go-daily.attempts";
    if (localStorage.getItem(key)) return;
    const attempt = (puzzleId: string, correct: boolean, order: number) => ({
      puzzleId,
      correct,
      date: "2026-12-12",
      solvedAtMs: Date.UTC(2026, 11, 12, 8, order),
      userMove: null,
    });
    localStorage.setItem(
      key,
      JSON.stringify([
        attempt("p-00001", false, 9),
        attempt("p-00001", true, 1),
        attempt("p-00002", false, 8),
        attempt("p-00003", false, 7),
        attempt("p-00108", false, 6),
        attempt("p-00417", false, 5),
        attempt("p-00109", false, 4),
        attempt("p-00004", false, 2),
        attempt("p-00004", true, 3),
      ]),
    );
  });
  await page.goto("/zh/stats");
  await page.getByRole("link", { name: "打开错题复习" }).click();
  const start = page.getByRole("link", { name: "开始复习" });
  await expect(start).toHaveAttribute("href", "/zh/puzzles/p-00001");
  await expect(page.getByText("p-00004", { exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: /手筋/ }).click();
  await expect(start).toHaveAttribute("href", "/zh/puzzles/p-00108");
  await expect(page.getByText("p-00001", { exact: true })).toHaveCount(0);
  await start.click();
  await expect(page).toHaveURL(/\/zh\/puzzles\/p-00108$/);
  await expect(page.locator("canvas").first()).toBeVisible();
});
