import { expect, test } from "@playwright/test";

test.describe("site health", () => {
  test("a puzzle does not preload other pages before the visitor navigates", async ({ page }) => {
    const prefetched: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (request.headers()["next-router-prefetch"] && /^\/en(?:\/|$)/.test(pathname)) {
        prefetched.push(pathname);
      }
    });
    await page.goto("/en/puzzles/p-00419");
    await expect(page.locator("main canvas").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(prefetched).toEqual([]);
    await page.locator('header a[href="/en/pricing"]').first().click();
    await expect(page).toHaveURL(/\/en\/pricing$/);
  });

  test("serves robots.txt and sitemap.xml", async ({ request }) => {
    const robots = await request.get("/robots.txt");
    expect(robots.ok()).toBe(true);
    const policy = await robots.text();
    expect(policy).toContain(
      "User-Agent: Meta-WebIndexer\nUser-Agent: Meta-ExternalAgent\nUser-Agent: AhrefsBot\nDisallow: /\n\n",
    );
    expect(policy).toContain("User-Agent: *\nAllow: /\n");
    expect(policy).toContain("Sitemap:");

    const sitemap = await request.get("/sitemap.xml");
    expect(sitemap.ok()).toBe(true);
    expect(await sitemap.text()).toContain("<urlset");
  });

  // Whether Supabase is reachable depends on the env the build was made with
  // (NEXT_PUBLIC_* is inlined at build time, so a local build that saw
  // .env.local probes the real project while CI's does not). Asserting a
  // particular verdict would therefore only ever be right in one of the two.
  //
  // The invariant that holds either way is that the endpoint does not lie:
  // the HTTP status and the self-reported state have to agree. A probe that
  // answered 200 while reporting "degraded" is exactly what would defeat
  // uptime monitoring, and that is what this catches.
  test("reports a health verdict its status code agrees with", async ({ request }) => {
    const response = await request.get("/api/health");
    expect([200, 503]).toContain(response.status());

    const body = await response.json();
    expect(["healthy", "degraded"]).toContain(body.status);
    expect(body.status === "healthy").toBe(response.status() === 200);
    expect(["ok", "error", "skipped"]).toContain(body.checks.supabase);
    expect(Date.parse(body.timestamp)).not.toBeNaN();
  });

  test("sends the security headers the app sets in next.config.ts", async ({ request }) => {
    const response = await request.get("/en");
    const headers = response.headers();
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    // The coach reaches DeepSeek from the server, so the browser has no reason to.
    expect(headers["content-security-policy"]).not.toContain("api.deepseek.com");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  });

  test("keeps the landing page free of errors and automatic login interruptions", async ({
    page,
  }) => {
    // A standalone production build must not try to load Vercel-only scripts.
    const THIRD_PARTY = /posthog/i;
    const errors: string[] = [];

    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const source = msg.location()?.url ?? "";
      if (THIRD_PARTY.test(source) || THIRD_PARTY.test(msg.text())) return;
      errors.push(`${msg.text()} (${source})`);
    });
    page.on("pageerror", (err) => {
      if (THIRD_PARTY.test(err.message)) return;
      errors.push(err.message);
    });

    await page.clock.install();
    await page.goto("/en");
    await page.waitForLoadState("networkidle");
    await page.clock.fastForward(3001);

    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Today's Puzzle" })).toBeVisible();
    expect(errors).toEqual([]);
  });
});
