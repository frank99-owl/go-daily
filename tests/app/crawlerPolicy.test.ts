// @vitest-environment node
import { describe, expect, it } from "vitest";

import robots from "@/app/robots";
import { getSiteUrl } from "@/lib/siteUrl";
import config from "@/vercel.json";

const crawlers = ["Meta-WebIndexer", "Meta-ExternalAgent", "AhrefsBot"];
const rule = config.routes[0];
const path = new RegExp(`^${rule.src}$`);
const agent = new RegExp(rule.has[0].value);

describe("crawler policy", () => {
  it("keeps the sitemap and default policy available to search and sharing", () => {
    expect(robots()).toEqual({
      rules: [
        { userAgent: crawlers, disallow: "/" },
        { userAgent: "*", allow: "/", disallow: ["/api/", "/account", "/login"] },
      ],
      sitemap: `${getSiteUrl()}/sitemap.xml`,
    });
  });

  it("restricts only read requests and lets every crawler read robots.txt", () => {
    expect(rule.methods).toEqual(["GET", "HEAD"]);
    expect(rule.mitigate.action).toBe("deny");
    expect(rule.has).toHaveLength(1);
    expect(rule.has[0]).toMatchObject({ type: "header", key: "user-agent" });
    expect(path.test("/robots.txt")).toBe(false);
    for (const url of ["/", "/en", "/zh/login", "/en/puzzles/p-00419", "/sitemap.xml"]) {
      expect(path.test(url), url).toBe(true);
    }
  });

  it.each(crawlers)("matches the complete %s product name across versions and casing", (name) => {
    for (const token of [name, name.toLowerCase(), name.toUpperCase()]) {
      expect(agent.test(token)).toBe(true);
      expect(agent.test(`${token}/1.1 (+https://example.org/)`)).toBe(true);
      expect(agent.test(`Mozilla/5.0 (compatible; ${token}/7.0; +https://example.org/)`)).toBe(
        true,
      );
      expect(agent.test(`Not${token}/1.0`)).toBe(false);
      expect(agent.test(`${token}Other/1.0`)).toBe(false);
    }
  });

  it.each([
    "",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) [FBAN/FBIOS;FBAV/440.0]",
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Googlebot-Image/1.0",
    "Google-InspectionTool/1.0",
    "bingbot/2.0",
    "facebookexternalhit/1.1",
    "Facebot",
    "meta-externalfetcher/1.1",
    "WhatsApp/2.24.1",
    "Twitterbot/1.0",
    "LinkedInBot/1.0",
    "Slackbot-LinkExpanding 1.0",
    "TelegramBot (like TwitterBot)",
    "Discordbot/2.0",
    "MicroMessenger/8.0",
    "AhrefsSiteAudit/6.1",
  ])("does not deny %s", (userAgent) => {
    expect(agent.test(userAgent)).toBe(false);
  });
});
