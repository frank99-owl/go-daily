import { expect, test } from "@playwright/test";

/**
 * The core loop a signed-out visitor can complete: open the day's puzzle,
 * play a stone on the board, and land on the result. This is the path that
 * unit tests cover only in pieces — board geometry, the attempt API, the
 * reveal token, and the result page each have their own suite, but nothing
 * else exercises them wired together in a browser.
 */
test.describe("daily puzzle", () => {
  test("renders the day's puzzle with a board and a prompt", async ({ page }) => {
    await page.goto("/en/today");

    // The canvas sets role="img", but it also goes aria-hidden whenever the
    // keyboard layer is active, so match the label rather than the role.
    const board = page.locator('canvas[aria-label^="Go board"]');
    await expect(board.first()).toBeVisible();
    await expect(page.locator("h1")).toBeVisible();
  });

  test("accepts a move on the board and reaches a result", async ({ page }) => {
    await page.goto("/en/today");

    const board = page.locator('canvas[aria-label^="Go board"]').first();
    await expect(board).toBeVisible();

    // Use the first unoccupied point near the centre. A randomly selected
    // puzzle may already have a stone on the exact centre intersection.
    const boardControl = page.getByRole("group", { name: /Go board/ });
    await boardControl.press("Enter");
    const confirm = page.getByRole("button", { name: "Confirm move" });
    if (await confirm.isDisabled()) {
      // A vacant centre may also be suicide. The outer edge is usually empty.
      const box = await board.boundingBox();
      await board.click({ position: { x: box!.width * 0.94, y: box!.height * 0.94 } });
    }
    await expect(confirm).toBeEnabled();
    const judged = page.waitForResponse("**/api/puzzle/attempt");
    const revealed = page.waitForResponse("**/api/puzzle/reveal");
    await confirm.click();
    expect((await judged).status()).toBe(200);
    await expect(page).toHaveURL(/\/en\/result\?id=.+/);
    expect((await revealed).status()).toBe(200);
    await expect(page.getByText(/^(Correct!|Not quite)$/)).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^(Play solution|View solution)$/ }),
    ).toBeVisible();
  });

  test("keeps the puzzle collection browsable", async ({ page }) => {
    const response = await page.goto("/en/puzzles");
    expect(response?.status()).toBe(200);
    // During streaming a hidden Suspense tree can briefly contain a second
    // copy of the title. Check the one that a visitor can actually reach.
    await expect(
      page.getByRole("heading", { level: 1, name: "Library", exact: true }),
    ).toBeVisible();
    await expect(page.locator('main a[href*="/puzzles/p-"]').first()).toBeVisible();
  });
});
