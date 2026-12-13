import "server-only";

import { getSiteUrl } from "app/lib/site-url";

const normalizeSiteUrl = () => getSiteUrl().replace(/\/+$/, "");

export const getAiDiscoverySiteUrl = normalizeSiteUrl;

export const AI_DISCOVERY_LINKS = [
  { href: "/llms.txt", rel: "describedby", title: "PartsON — короткий довідник для ШІ" },
  { href: "/llms-full.txt", rel: "help", title: "PartsON — повний довідник для ШІ" },
] as const;

type AiDiscoveryPath = (typeof AI_DISCOVERY_LINKS)[number]["href"];

export const createAiTextResponse = (content: string, pathname?: AiDiscoveryPath) =>
  new Response(`${content.trim()}\n`, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
      "X-Content-Type-Options": "nosniff",
      // Canonical HTTP links work for plain-text documents too. These are
      // descriptive links, not preload hints competing with critical assets.
      ...(pathname ? {
        "Content-Language": "en",
        Link: [
          `<${getAiDiscoverySiteUrl()}${pathname}>; rel="canonical"`,
          ...AI_DISCOVERY_LINKS.filter((link) => link.href !== pathname).map((link) =>
            `<${getAiDiscoverySiteUrl()}${link.href}>; rel="${link.rel}"; type="text/plain"`
          ),
        ].join(", "),
      } : {}),
    },
  });
