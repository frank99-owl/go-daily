import { expect, test } from "@playwright/test";

test("a result shares a clean link to the same playable puzzle", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Exercise the manual fallback without touching the system clipboard.
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", { value: undefined }),
  );
  await page.goto("/zh/result?id=p-00004&source=onboarding");
  await page.getByRole("button", { name: "复制题目链接" }).click();
  const url = new URL(await page.getByRole("textbox", { name: "复制题目链接" }).inputValue());
  expect(url.pathname + url.search).toBe("/zh/puzzles/p-00004?via=share");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载图片" }).click();
  expect((await download).suggestedFilename()).toBe("go-daily-p-00004.png");
  await page.goto(url.pathname + url.search);
  await expect(page.locator("canvas").first()).toBeVisible();
  await expect(page.getByText("黑先活", { exact: true }).first()).toBeVisible();
});
