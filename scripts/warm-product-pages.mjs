#!/usr/bin/env node
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { prioritizeByClicks } from "./warm-gsc-priority.mjs";

// Every release starts with an empty ISR cache, so the first request for each
// product page renders from scratch: 1-2.4 s to the first byte on production
// against ~0.2 s for a cached one, and the hero photo (/product-image, fetched
// from 1C on a miss) adds another ~1.2 s to LCP. Googlebot is usually that
// first visitor. This walks the product sitemaps after a deploy and requests
// each page and its sitemap image once, so crawlers and buyers get cache hits.
//
//   node scripts/warm-product-pages.mjs [--base=https://partson.shop]
//     [--concurrency=1] [--delay-ms=1000] [--limit=0] [--no-images] [--all]
//     [--offset=0] [--gsc=Pages.csv]
//
// --offset (alias --start) skips N unique pages after ranking and before
// --limit. Use the same sitemap selection and GSC export when resuming.
// --delay-ms pauses each worker between completed page/image pairs.
//
// --sections=product,groups,manufacturers,auto selects individual sections.
// --all also warms every other child sitemap (car models, groups,
// manufacturers, blog, info pages). Car-model pages are the slowest cold
// renders (5-14 s measured on production, 12/2026), so they matter most.
//
// Concurrency stays low on purpose: each miss queries 1C, which is slower and
// less stable under parallel load than the site itself.

const { values: args } = parseArgs({
  options: {
    base: { type: "string" },
    concurrency: { type: "string" },
    limit: { type: "string" },
    "delay-ms": { type: "string" },
    offset: { type: "string" },
    start: { type: "string" },
    gsc: { type: "string" },
    sections: { type: "string" },
    all: { type: "boolean" },
    "no-images": { type: "boolean" },
  },
});
function integerOption(key, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (args[key] === undefined) return fallback;
  const value = Number(args[key]);
  if (!/^\d+$/.test(args[key]) || value < min || value > max) {
    throw new Error(`Expected --${key} to be an integer between ${min} and ${max}`);
  }
  return value;
}
if (args.start !== undefined && args.offset !== undefined) {
  throw new Error("Specify either --offset or --start, not both");
}
if (args.gsc !== undefined && !args.gsc.trim()) throw new Error("Expected --gsc=Pages.csv");
const base = new URL(args.base || process.env.SITE_URL || "https://partson.shop").origin;
const concurrency = integerOption("concurrency", 1, 1);
const limit = integerOption("limit", 0);
const delayMs = integerOption("delay-ms", 1000, 0, 2_147_483_647);
const offset = integerOption(args.start !== undefined ? "start" : "offset", 0);
const warmImages = !args["no-images"];
const warmAllSitemaps = args.all ?? false;
const sections = new Set(String(args.sections || "product").split(",").map((value) => value.trim()));
const SECTION_SITEMAPS = {
  product: /\/product\/sitemap\/\d+\.xml$/,
  groups: /\/groups-sitemap\.xml$/,
  manufacturers: /\/manufacturers-sitemap\.xml$/,
  auto: /\/auto-sitemap\.xml$/,
};
const isProductSitemap = (url) => /\/product\/sitemap\/\d+\.xml$/.test(url);
const REQUEST_TIMEOUT_MS = 20000;
const headers = { "user-agent": "PartsON-cache-warmer/1.0", accept: "text/html,*/*" };

const decodeXml = (value) =>
  value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"');

// Staging serves canonical production URLs in XML. Always warm the chosen host.
const targetUrl = (loc) => {
  const url = new URL(decodeXml(loc.trim()), base);
  return base + url.pathname + url.search;
};

const fetchText = async (url) => {
  const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.text();
};

// Each product <url> carries its page and, when it has one, the photo URL the
// page itself renders as the hero image.
const readProductEntries = async () => {
  const index = await fetchText(`${base}/sitemap.xml`);
  const sitemapUrls = [...index.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((match) => targetUrl(match[1]))
    .filter((url) => warmAllSitemaps || [...sections].some(section => SECTION_SITEMAPS[section]?.test(url)))
    // Product sitemaps last: the slow non-product pages get warmed first.
    .sort((a, b) => (warmAllSitemaps ? 1 : -1) * (Number(isProductSitemap(a)) - Number(isProductSitemap(b))));

  const entries = [];
  const seenPages = new Set();
  for (const sitemapUrl of sitemapUrls) {
    // The index and its chunks are regenerated independently: a chunk that
    // vanished after a snapshot refresh must not abort the whole night run.
    let xml;
    try {
      xml = await fetchText(sitemapUrl);
    } catch (error) {
      console.error(`skip sitemap: ${error instanceof Error ? error.message : error}`);
      continue;
    }
    for (const block of xml.split("<url>").slice(1)) {
      const page = block.match(/<loc>([^<]+)<\/loc>/);
      const image = block.match(/<image:loc>([^<]+)<\/image:loc>/);
      if (!page) continue;
      const pageUrl = targetUrl(page[1]);
      if (seenPages.has(pageUrl)) continue;
      seenPages.add(pageUrl);
      // Only product images come from 1C on a miss; the rest are static files.
      const imageUrl = image && isProductSitemap(sitemapUrl) ? targetUrl(image[1]) : "";
      entries.push({ page: pageUrl, image: imageUrl });
      if (!args.gsc && limit && entries.length - offset >= limit) return entries.slice(offset);
    }
  }
  if (!entries.length) throw new Error("No pages found in sitemap");
  const ordered = args.gsc ? await prioritizeByClicks(entries, args.gsc) : entries;
  if (offset > ordered.length) throw new Error(`Offset ${offset} exceeds ${ordered.length} pages`);
  return ordered.slice(offset, limit ? offset + limit : undefined);
};

const RETRY_DELAY_MS = 2500;

// A cold /product-image or page can answer 503 while 1C is slow under load;
// one delayed retry usually lands it in the cache.
const warm = async (url) => {
  const first = await warmOnce(url);
  if (first.status !== 0 && first.status < 500) return first;
  await sleep(RETRY_DELAY_MS);
  return { ...(await warmOnce(url)), retried: true };
};

const warmOnce = async (url) => {
  const startedAt = performance.now();
  try {
    const response = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const ttfb = performance.now() - startedAt;
    // Drain the body for keep-alive without retaining a full page or photo.
    if (response.body) for await (const chunk of response.body) void chunk;
    return { status: response.status, cache: response.headers.get("x-nextjs-cache") || "-", ttfb };
  } catch (error) {
    return { status: 0, cache: "ERR", ttfb: performance.now() - startedAt, error: String(error?.message || error) };
  }
};

const percentile = (values, p) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};

const main = async () => {
  const entries = await readProductEntries();
  console.log(`Warming ${entries.length} ${warmAllSitemaps ? "sitemap" : [...sections].join(", ")} pages on ${base} (concurrency ${concurrency}, delay ${delayMs}ms, offset ${offset}${warmImages ? ", with images" : ""})`);

  const pageResults = [];
  const imageResults = [];
  let failures = 0;
  const recordFailure = (index, message) => {
    // Keep individual retries possible even if the process stops mid-run.
    failures += 1;
    console.warn(`  Failed ${message} · retry --offset=${offset + index} --limit=1`);
  };
  let next = 0;
  let done = 0;
  // A slower worker may still be processing an earlier page.
  const active = new Set();

  const worker = async () => {
    while (next < entries.length) {
      const index = next++;
      active.add(index);
      const entry = entries[index];
      const page = await warm(entry.page);
      pageResults.push(page);
      if (page.status !== 200) recordFailure(index, `${page.status || page.error} ${entry.page}`);
      if (warmImages && entry.image) {
        const image = await warm(entry.image);
        imageResults.push(image);
        if (image.status !== 200 && image.status !== 404) recordFailure(index, `image ${image.status || image.error} ${entry.image}`);
      }
      active.delete(index);
      done += 1;
      if (done % 100 === 0 || done === entries.length) {
        const resume = offset + Math.min(next, ...active);
        console.log(`  ${done}/${entries.length} · resume --offset=${resume}`);
      }
      if (delayMs && next < entries.length) await sleep(delayMs);
    }
  };

  const startedAt = performance.now();
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker));

  const byCache = pageResults.reduce((counts, result) => {
    counts[result.cache] = (counts[result.cache] || 0) + 1;
    return counts;
  }, {});
  const ttfbs = pageResults.map((result) => result.ttfb);
  console.log(`Done in ${Math.round((performance.now() - startedAt) / 1000)} s`);
  const retried = [...pageResults, ...imageResults].filter((result) => result.retried).length;
  if (retried > 0) console.log(`Retried after 5xx/timeout: ${retried}`);
  console.log(`Pages: ${JSON.stringify(byCache)} · TTFB p50 ${Math.round(percentile(ttfbs, 50))} ms, p90 ${Math.round(percentile(ttfbs, 90))} ms`);
  if (warmImages) {
    const imageTimes = imageResults.map((result) => result.ttfb);
    console.log(`Images: ${imageResults.length} · TTFB p50 ${Math.round(percentile(imageTimes, 50))} ms, p90 ${Math.round(percentile(imageTimes, 90))} ms`);
  }
  if (failures > 0) {
    console.log(`Failures (${failures})`);
    process.exitCode = 1;
  }
};

await main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
