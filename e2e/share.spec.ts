import { expect, test } from "@playwright/test";

test("social cards link to the same unsolved puzzle without the entry query", async ({
  page,
  request,
}) => {
  const path = "/en/puzzles/p-00003";
  await page.goto(path + "?via=youtube");
  const og = page.locator('meta[property="og:image"]');
  const twitter = page.locator('meta[name="twitter:image"]');
  const canonical = await page.locator('link[rel="canonical"]').getAttribute("href");
  expect(new URL(canonical!).pathname).toBe(path);
  await expect(og).toHaveAttribute("content", canonical + "/preview.png");
  await expect(twitter).toHaveAttribute("content", canonical + "/preview.png");
  await expect(page.locator('meta[property="og:image:alt"]')).toHaveAttribute(
    "content",
    "Black to play and live",
  );
  const preview = await request.get(path + "/preview.png");
  expect(preview.status()).toBe(200);
  expect(preview.headers()["content-type"]).toContain("image/png");
  const png = await preview.body();
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  expect((await request.get("/en/puzzles/unknown-puzzle/preview.png")).status()).toBe(404);
});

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
