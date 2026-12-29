import type { MetadataRoute } from "next";

import { getSiteUrl } from "app/lib/site-url";

export default function robots(): MetadataRoute.Robots {
  const siteUrl = getSiteUrl();
  const siteHost = new URL(siteUrl).host;
  const publicContentRules = {
    // Blog images (og:image, JSON-LD image, inline article photos) are
    // served from /api/blog/og-image — the longer Allow wins over /api/.
    allow: ["/", "/api/blog/og-image/"],
    // Catalog search results are noindex and each one is a full-catalog
    // search; crawlers walked ~14.5k of them on 10.12.2026 alone.
    disallow: ["/api/", "/admin/", "/__health", "/*?search=", "/*&search="],
  };
  // AI training crawlers don't need product photos (ClaudeBot fetched ~9k
  // /product-image/ URLs in a morning, many of them cold misses) and accept
  // a Crawl-delay; Google ignores Crawl-delay, so search crawling is unaffected.
  const aiTrainingRules = {
    allow: publicContentRules.allow,
    disallow: [...publicContentRules.disallow, "/product-image/", "/price-photo/"],
    crawlDelay: 3,
  };

  return {
    rules: [
      {
        userAgent: "*",
        ...publicContentRules,
      },
      // Search engines don't need the generated share cards: Search Console
      // listed ~276 of 1 000 "crawled – not indexed" samples (22.12.2026) as
      // /auto/…/opengraph-image/card and /twitter-image/card. Social
      // previewers (facebookexternalhit, TelegramBot…) use the wildcard group
      // and still fetch them. A named group replaces "*" for these bots, so
      // it repeats the public rules.
      {
        userAgent: ["Googlebot", "Bingbot"],
        allow: publicContentRules.allow,
        disallow: [
          ...publicContentRules.disallow,
          "/*/opengraph-image",
          "/*/twitter-image",
        ],
      },
      // Explicit groups make the site's intent unambiguous to AI search
      // crawlers. Each group repeats the private-route exclusions because a
      // crawler matching a specific group does not inherit the wildcard one.
      {
        userAgent: "OAI-SearchBot",
        ...publicContentRules,
      },
      {
        userAgent: "ChatGPT-User",
        ...publicContentRules,
      },
      {
        userAgent: "GPTBot",
        ...publicContentRules,
      },
      {
        userAgent: "PerplexityBot",
        ...publicContentRules,
      },
      {
        userAgent: ["Claude-SearchBot", "Claude-User"],
        ...publicContentRules,
      },
      {
        userAgent: ["ClaudeBot", "Amazonbot", "CCBot"],
        ...aiTrainingRules,
      },
      // SEO-tool crawlers walk every product URL back to back, and each cold
      // product render queries the single-threaded 1C — their bursts slowed
      // Googlebot's responses to 5–15 s. They honour Crawl-delay (Google
      // ignores it, so search crawling is unaffected).
      // Catalog search results (noindex) fire several full-catalog 1C
      // queries each; MJ12bot/DotBot walked thousands of them a day and kept
      // every 1C worker busy. Products stay reachable through the sitemap.
      // 26.11: they still made ~3.7k requests a day under Crawl-delay at an
      // average 6.9 s per product page (every one a cold 1C render), so they
      // are shut out entirely. Backlink-tool data does not affect Google.
      {
        userAgent: [
          "SemrushBot",
          "AhrefsBot",
          "DotBot",
          "MJ12bot",
          "Reflectionbot",
          "SERankingBacklinksBot",
          "BLEXBot",
          "barkrowler",
          "serpstatbot",
          "DataForSeoBot",
          "PetalBot",
          "Bytespider",
        ],
        disallow: ["/"],
      },
    ],
    sitemap: [`${siteUrl}/sitemap.xml`],
    host: siteHost,
  };
}
