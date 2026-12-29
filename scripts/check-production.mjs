#!/usr/bin/env node
// Read-only production audit: page availability, search control queries,
// catalog sorting/filters/pagination, product pages vs JSON-LD, sitemaps vs
// Merchant feed, redirects, SEO metadata and (optionally) browser errors.
//
// It never logs in, submits forms, creates orders or writes data: only GET
// page/XML requests and the public read-only catalog POST /api/catalog-page.
//
//   npm run check:production
//   PRODUCTION_ORIGIN=https://partson.shop node scripts/check-production.mjs
//   node scripts/check-production.mjs --origin=https://partson.shop --products=20 --no-browser --no-python
//
// Requests run with concurrency <= 3 and a short pause between them. Each
// request that fails (network error, timeout, 5xx, 429) is retried once after
// a delay; the report separates "recovered on retry" from "failed twice".
// Reports: output/production-check-<timestamp>/ (summary.md + JSON/CSV).
// Exit code 1 only on hard failures.

import { mkdir, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifySearchResults, codeKey } from "./lib/production-check-search.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, "").split("=");
    return [key, rest.length ? rest.join("=") : "true"];
  })
);
const ORIGIN = (args.get("origin") || process.env.PRODUCTION_ORIGIN || "https://partson.shop").replace(/\/+$/, "");
const PRODUCT_SAMPLE = Math.max(1, Number(args.get("products") || 20));
const FEED_SAMPLE = Math.max(1, Number(args.get("feed-sample") || 8));
const DIRECTORY_SAMPLE = Math.max(1, Number(args.get("directory-sample") || 3));
const RUN_BROWSER = args.get("no-browser") !== "true";
const RUN_PYTHON = args.get("no-python") !== "true";
const TIMEOUT_MS = 20_000;
const FEED_TIMEOUT_MS = 90_000;
const RETRY_DELAY_MS = 3_000;
const PAUSE_MS = 150;
const MAX_CONCURRENCY = 3;
const UA = "PartsON-Production-Check/1.0 (read-only)";

const startedAt = new Date();
const stamp = startedAt.toISOString().replace(/\.\d+Z$/, "Z").replace(/:/g, "-");
const OUT_DIR = path.join(ROOT, "output", `production-check-${stamp}`);

const hardFailures = [];
const warnings = [];
const notes = [];
const retryLog = [];
const stats = { requests: 0, retries: 0 };
const fail = (section, message, details) => hardFailures.push({ section, message, ...(details ? { details } : {}) });
const warn = (section, message, details) => warnings.push({ section, message, ...(details ? { details } : {}) });
const log = (...parts) => console.log(`[${((Date.now() - startedAt.getTime()) / 1000).toFixed(1)}s]`, ...parts);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- HTTP -------------------------------------------------------------------

let active = 0;
const waiting = [];
async function withSlot(task) {
  if (active >= MAX_CONCURRENCY) await new Promise((resolve) => waiting.push(resolve));
  active += 1;
  try {
    return await task();
  } finally {
    await sleep(PAUSE_MS);
    active -= 1;
    waiting.shift()?.();
  }
}

const toOrigin = (url) => {
  const parsed = new URL(url, ORIGIN);
  const origin = new URL(ORIGIN);
  parsed.protocol = origin.protocol;
  parsed.host = origin.host;
  return parsed.toString();
};

async function rawFetch(url, { method = "GET", body, headers = {}, timeout = TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const start = performance.now();
  try {
    const response = await fetch(url, {
      method,
      body,
      headers: { "user-agent": UA, ...headers },
      redirect: "manual",
      signal: controller.signal,
    });
    const text = await response.text();
    return { ok: true, status: response.status, headers: response.headers, text, ms: Math.round(performance.now() - start) };
  } catch (error) {
    return { ok: false, status: 0, error: error?.name === "AbortError" ? `timeout ${timeout} ms` : String(error?.cause?.code || error?.message || error), ms: Math.round(performance.now() - start) };
  } finally {
    clearTimeout(timer);
  }
}

const isTransient = (result) => !result.ok || result.status >= 500 || result.status === 429;
const describe = (result) => (result.ok ? `HTTP ${result.status}` : result.error);

async function request(url, options = {}) {
  return withSlot(async () => {
    stats.requests += 1;
    let result = await rawFetch(url, options);
    if (isTransient(result)) {
      const first = describe(result);
      stats.retries += 1;
      await sleep(RETRY_DELAY_MS);
      stats.requests += 1;
      result = await rawFetch(url, options);
      const recovered = !isTransient(result);
      retryLog.push({ url, method: options.method || "GET", first, second: describe(result), recovered });
      result.retried = true;
      result.recovered = recovered;
    }
    return result;
  });
}

// Follows redirects by hand so every hop is recorded.
async function fetchPage(url, options = {}) {
  const chain = [];
  let current = url;
  const seen = new Set();
  for (let hop = 0; hop < 6; hop += 1) {
    if (seen.has(current)) return { url, finalUrl: current, chain, loop: true, status: 0, ok: false, error: "redirect loop" };
    seen.add(current);
    const result = await request(current, options);
    if (result.ok && result.status >= 300 && result.status < 400 && result.headers.get("location")) {
      const next = new URL(result.headers.get("location"), current).toString();
      chain.push({ status: result.status, from: current, to: next });
      current = next;
      continue;
    }
    return { ...result, url, finalUrl: current, chain, loop: false };
  }
  return { url, finalUrl: current, chain, loop: false, ok: false, status: 0, error: "too many redirects" };
}

async function postCatalog(body) {
  const result = await request(`${ORIGIN}/api/catalog-page`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", accept: "application/json" },
  });
  if (!result.ok || result.status !== 200) return { error: describe(result), result };
  try {
    return { data: JSON.parse(result.text), result };
  } catch {
    return { error: "invalid JSON", result };
  }
}

// ---- HTML helpers -----------------------------------------------------------

const decodeEntities = (value) =>
  String(value ?? "")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
const stripTags = (value) => decodeEntities(String(value ?? "").replace(/<!--.*?-->/gs, "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
const attr = (tag, name) => {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
  return match ? decodeEntities(match[2] ?? match[3] ?? "") : null;
};

function parseHtml(html) {
  const head = html;
  const titles = [...head.matchAll(/<title[^>]*>([\s\S]*?)<\/title>/gi)].map((m) => stripTags(m[1]));
  const metas = [...head.matchAll(/<meta\s[^>]*>/gi)].map((m) => m[0]);
  const metaContent = (key) =>
    metas.filter((tag) => (attr(tag, "name") || attr(tag, "property") || "").toLowerCase() === key).map((tag) => attr(tag, "content") || "");
  const canonicals = [...head.matchAll(/<link\s[^>]*>/gi)]
    .map((m) => m[0])
    .filter((tag) => (attr(tag, "rel") || "").split(/\s+/).includes("canonical"))
    .map((tag) => attr(tag, "href") || "");
  const h1 = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => stripTags(m[1]));
  const lang = (html.match(/<html[^>]*\slang="([^"]*)"/i) || [])[1] || null;
  const jsonLd = [];
  const jsonLdErrors = [];
  for (const match of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      jsonLd.push(JSON.parse(match[1]));
    } catch (error) {
      jsonLdErrors.push(String(error.message).slice(0, 160));
    }
  }
  return {
    titles,
    descriptions: metaContent("description"),
    robots: metaContent("robots"),
    canonicals,
    h1,
    lang,
    jsonLd,
    jsonLdErrors,
    ogTitle: metaContent("og:title")[0] || null,
  };
}

function* jsonNodes(value) {
  if (Array.isArray(value)) for (const item of value) yield* jsonNodes(item);
  else if (value && typeof value === "object") {
    if (value["@type"]) yield value;
    if (Array.isArray(value["@graph"])) yield* jsonNodes(value["@graph"]);
  }
}
const typeIs = (node, type) => (Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]]).includes(type);
const parseMoney = (value) => {
  const cleaned = String(value ?? "").replace(/[\s  ]/g, "").replace(/[^\d.,]/g, "").replace(",", ".");
  const number = Number(cleaned);
  return cleaned && Number.isFinite(number) ? number : null;
};
const sameUrl = (a, b) => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && decodeURI(x.pathname).replace(/\/$/, "") === decodeURI(y.pathname).replace(/\/$/, "") && x.search === y.search;
  } catch {
    return false;
  }
};
const pickRandom = (list, count) => {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
};
const locs = (xml) => [...String(xml).matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => decodeEntities(m[1]));

// ---- Sections ---------------------------------------------------------------

const report = { origin: ORIGIN, startedAt: startedAt.toISOString() };

async function checkSitemaps() {
  log("sitemaps");
  const index = await fetchPage(`${ORIGIN}/sitemap.xml`);
  const section = { index: { status: index.status, error: index.error || null, chain: index.chain }, children: [], duplicates: [], totals: {} };
  report.sitemaps = section;
  if (!index.ok || index.status !== 200 || !/<sitemapindex/i.test(index.text || "")) {
    fail("sitemaps", `/sitemap.xml: ${describe(index)} або не sitemapindex`);
    return { productUrls: [], byKind: {} };
  }
  const children = locs(index.text);
  const seen = new Map();
  const duplicates = [];
  const byKind = {};
  for (const child of children) {
    const result = await fetchPage(toOrigin(child));
    const urls = result.ok && result.status === 200 ? locs((result.text || "").replace(/<image:image>[\s\S]*?<\/image:image>/g, "")) : [];
    const kind = /\/product\/sitemap\//.test(child) ? "product" : new URL(child).pathname.replace(/^\//, "").replace(/\.xml$/, "");
    const entry = { url: child, kind, status: result.status, error: result.error || null, entries: urls.length, withinDuplicates: 0, isUrlset: /<urlset/i.test(result.text || ""), retried: Boolean(result.retried) };
    if (!result.ok || result.status !== 200) fail("sitemaps", `${child}: ${describe(result)}`);
    else if (!entry.isUrlset) fail("sitemaps", `${child}: не urlset`);
    else if (!urls.length && kind === "product") fail("sitemaps", `${child}: порожній товарний sitemap`);
    for (const url of urls) {
      if (seen.has(url)) {
        if (seen.get(url) === child) entry.withinDuplicates += 1;
        duplicates.push({ url, first: seen.get(url), second: child });
      } else seen.set(url, child);
      (byKind[kind] ||= []).push(url);
    }
    section.children.push(entry);
  }
  section.duplicates = duplicates;
  section.totals = { sitemaps: children.length, entries: section.children.reduce((sum, c) => sum + c.entries, 0), unique: seen.size, duplicates: duplicates.length };
  for (const [kind, urls] of Object.entries(byKind)) section.totals[kind] = urls.length;
  if (duplicates.length) warn("sitemaps", `${duplicates.length} дублікатів URL між/всередині sitemap`, duplicates.slice(0, 10));
  const foreign = [...seen.keys()].filter((url) => !url.startsWith(new URL(children[0] || ORIGIN).origin));
  if (foreign.length) warn("sitemaps", `${foreign.length} URL з іншим доменом`, foreign.slice(0, 5));
  return { productUrls: byKind.product || [], byKind };
}

function pageSeo(result, parsed) {
  const issues = [];
  const noindex = parsed.robots.some((value) => /noindex|none/i.test(value));
  if (parsed.titles.length !== 1) issues.push(`title: ${parsed.titles.length}`);
  if (!parsed.titles[0]) issues.push("порожній title");
  if (parsed.descriptions.length !== 1) issues.push(`meta description: ${parsed.descriptions.length}`);
  else if (!parsed.descriptions[0].trim()) issues.push("порожній meta description");
  if (parsed.canonicals.length !== 1) issues.push(`canonical: ${parsed.canonicals.length}`);
  else if (!noindex && !sameUrl(new URL(parsed.canonicals[0], result.finalUrl).toString(), result.finalUrl.split("#")[0])) {
    issues.push(`canonical ${parsed.canonicals[0]} ≠ URL`);
  }
  if (!noindex && parsed.h1.length !== 1) issues.push(`h1: ${parsed.h1.length}`);
  if (parsed.jsonLdErrors.length) issues.push(`JSON-LD не парситься: ${parsed.jsonLdErrors.length}`);
  if (parsed.lang && !/^uk/i.test(parsed.lang)) issues.push(`lang=${parsed.lang}`);
  if ((parsed.titles[0] || "").length > 70) issues.push(`довгий title (${parsed.titles[0].length})`);
  if ((parsed.descriptions[0] || "").length > 180) issues.push(`довгий description (${parsed.descriptions[0].length})`);
  return { noindex, issues };
}

function recordRedirects(section, result) {
  if (result.loop) fail(section, `петля редиректів: ${result.url}`, result.chain);
  else if (result.chain.length > 1) warn(section, `ланцюжок редиректів з ${result.chain.length} кроків: ${result.url}`, result.chain);
}

async function checkMainPages(byKind) {
  log("main pages");
  const fixed = ["/", "/katalog", "/groups", "/manufacturers", "/auto", "/inform", "/blog"];
  const sampleFrom = (kind, filter = () => true) =>
    pickRandom((byKind[kind] || []).filter(filter), DIRECTORY_SAMPLE).map((url) => new URL(url).pathname);
  const sampled = [
    ...sampleFrom("groups-sitemap", (url) => /\/groups\/[^/]+/.test(url)),
    ...sampleFrom("manufacturers-sitemap", (url) => /\/manufacturers\/[^/]+/.test(url)),
    ...sampleFrom("auto-sitemap", (url) => /\/auto\/[^/]+/.test(url)),
  ];
  const paths = [...new Set([...fixed, ...sampled])];
  const pages = await Promise.all(
    paths.map(async (pathname) => {
      const result = await fetchPage(`${ORIGIN}${pathname}`, { headers: { accept: "text/html" } });
      recordRedirects("pages", result);
      const row = {
        path: pathname,
        status: result.status,
        finalUrl: result.finalUrl,
        redirects: result.chain,
        ms: result.ms,
        retried: Boolean(result.retried),
        error: result.error || null,
      };
      if (!result.ok || result.status !== 200) {
        fail("pages", `${pathname}: ${describe(result)}${result.chain.length ? ` після ${result.chain.length} редиректів` : ""}`);
        return row;
      }
      if (result.chain.length) warn("pages", `${pathname} редиректить на ${result.finalUrl}`);
      const parsed = parseHtml(result.text);
      const seo = pageSeo(result, parsed);
      Object.assign(row, { title: parsed.titles[0] || "", description: parsed.descriptions[0] || "", canonical: parsed.canonicals[0] || "", h1: parsed.h1[0] || "", noindex: seo.noindex, seoIssues: seo.issues });
      if (seo.issues.length) warn("seo", `${pathname}: ${seo.issues.join("; ")}`);
      if (seo.noindex && fixed.includes(pathname)) fail("seo", `${pathname}: noindex на основній сторінці`);
      return row;
    })
  );
  // A made-up URL must answer 404, not 200 or 5xx.
  const missing = await fetchPage(`${ORIGIN}/production-check-missing-${Date.now()}`, { headers: { accept: "text/html" } });
  pages.push({ path: "(404 probe)", status: missing.status, finalUrl: missing.finalUrl, redirects: missing.chain, error: missing.error || null });
  if (missing.status !== 404) warn("pages", `неіснуюча сторінка повертає ${describe(missing)} замість 404`);
  const titles = new Map();
  for (const page of pages) if (page.title) titles.set(page.title, [...(titles.get(page.title) || []), page.path]);
  for (const [title, list] of titles) if (list.length > 1) warn("seo", `однаковий title на ${list.join(", ")}: ${title}`);
  report.pages = pages;
}

async function checkRedirects() {
  log("redirects");
  const rows = [];
  const target = `${ORIGIN}/groups/palyvna-systema`;
  const renamed = await fetchPage(`${ORIGIN}/groups/palyvna-systema-2`, { headers: { accept: "text/html" } });
  const first = renamed.chain[0];
  const permanent = first && [301, 308].includes(first.status) && sameUrl(first.to, target);
  rows.push({ from: "/groups/palyvna-systema-2", expected: "301/308 → /groups/palyvna-systema", chain: renamed.chain, finalStatus: renamed.status, ok: Boolean(permanent && renamed.chain.length === 1 && renamed.status === 200) });
  if (renamed.loop) fail("redirects", "петля на /groups/palyvna-systema-2", renamed.chain);
  else if (!permanent) warn("redirects", `/groups/palyvna-systema-2 ще не редиректить на /groups/palyvna-systema (${first ? `${first.status} → ${first.to}` : describe(renamed)}) — очікується після деплою`);
  else if (renamed.chain.length > 1 || renamed.status !== 200) warn("redirects", `/groups/palyvna-systema-2: ${renamed.chain.length} кроків, фінал ${describe(renamed)}`, renamed.chain);

  const generic = [
    { from: "/katalog/", expect: "/katalog" },
    { from: "/groups/", expect: "/groups" },
  ];
  if (ORIGIN.startsWith("https://")) generic.push({ from: ORIGIN.replace(/^https:/, "http:") + "/", expect: `${ORIGIN}/`, absolute: true });
  for (const item of generic) {
    const url = item.absolute ? item.from : `${ORIGIN}${item.from}`;
    const result = await fetchPage(url, { headers: { accept: "text/html" } });
    const ok = !result.loop && result.chain.length <= 1 && result.status === 200;
    rows.push({ from: item.from, expected: `≤1 крок → ${item.expect}`, chain: result.chain, finalStatus: result.status, ok });
    if (result.loop) fail("redirects", `петля редиректів ${item.from}`, result.chain);
    else if (!ok) warn("redirects", `${item.from}: ${result.chain.length} кроків, фінал ${describe(result)}`, result.chain);
  }
  report.redirects = rows;
}

const SEARCH_QUERIES = ["AP149", "AP1491", "AP149/1", "AP149/10", "AP149/2", "AP149/2-2X", "AP149/01", " ap149/1 "];

async function collectSearch(query, purpose) {
  const limit = purpose === "suggestions" ? 20 : 24;
  const items = [];
  const codes = new Set();
  const duplicates = [];
  let body = { searchQuery: query, searchFilter: "all", purpose, limit };
  let totalCount = null;
  let error = null;
  let pages = 0;
  // Suggestions: the first ranked page is what the dropdown shows. Catalog:
  // follow the cursor (up to 8 pages) to see the whole result set.
  for (let page = 0; page < (purpose === "suggestions" ? 1 : 8); page += 1) {
    const response = await postCatalog(body);
    if (response.error) {
      error = response.error;
      break;
    }
    pages += 1;
    const data = response.data;
    if (totalCount === null && typeof data.totalCount === "number") totalCount = data.totalCount;
    for (const item of data.items || []) {
      if (codes.has(item.code)) duplicates.push(item.code);
      else {
        codes.add(item.code);
        items.push(item);
      }
    }
    if (!data.hasMore || !data.nextCursor) break;
    body = { ...body, cursor: data.nextCursor, cursorField: data.cursorField || "" };
  }
  return { items, totalCount, duplicates, error, pages };
}

async function checkSearch() {
  log("search");
  const rows = [];
  const byQuery = {};
  for (const query of SEARCH_QUERIES) {
    for (const purpose of ["catalog", "suggestions"]) {
      const collected = await collectSearch(query, purpose);
      const classified = classifySearchResults(query, collected.items);
      const entry = {
        query,
        purpose,
        count: collected.items.length,
        totalCount: collected.totalCount,
        pages: collected.pages,
        error: collected.error,
        duplicates: collected.duplicates,
        items: classified,
      };
      byQuery[`${purpose}:${query}`] = entry;
      rows.push(entry);
      const label = `${purpose} «${query}»`;
      if (collected.error) fail("search", `${label}: ${collected.error}`);
      if (collected.duplicates.length) fail("search", `${label}: дублікати між сторінками ${collected.duplicates.join(", ")}`);
      if (purpose === "catalog" && typeof collected.totalCount === "number" && collected.totalCount !== collected.items.length && !collected.error && collected.pages < 8) {
        warn("search", `${label}: totalCount ${collected.totalCount}, отримано ${collected.items.length}`);
      }
      const partial = classified.filter((item) => item.flag === "partial");
      const unexplained = classified.filter((item) => item.flag === "unexplained");
      if (partial.length) fail("search", `${label}: ${partial.length} результат(и) лише за частковим номером`, partial.map((item) => `${item.code} ${item.article}: ${item.detail}`));
      if (unexplained.length) warn("search", `${label}: ${unexplained.length} результат(и) без пояснення артикулом/назвою`, unexplained.map((item) => `${item.code} ${item.article}: ${item.name}`));
      const q = codeKey(query);
      if ((q === "AP149/01" || q === "AP149/2") && collected.items.length && !classified.some((item) => item.reason === "article" || item.reason === "name-list")) {
        fail("search", `${label}: має бути порожнім (немає товару з точним номером), отримано ${collected.items.length}`);
      }
    }
  }
  // " ap149/1 " must behave exactly like "AP149/1".
  for (const purpose of ["catalog", "suggestions"]) {
    const a = byQuery[`${purpose}:AP149/1`];
    const b = byQuery[`${purpose}: ap149/1 `];
    if (a && b) {
      const left = a.items.map((item) => item.code).sort().join(",");
      const right = b.items.map((item) => item.code).sort().join(",");
      if (left !== right) warn("search", `${purpose}: « ap149/1 » дає інший набір, ніж «AP149/1» (${b.count} проти ${a.count})`);
    }
  }
  report.search = rows;
}

const priceOf = (item) => (typeof item.priceEuro === "number" && item.priceEuro > 0 ? item.priceEuro : null);

async function listCatalog(body, pages) {
  const items = [];
  const pageCodes = [];
  let current = { purpose: "catalog", limit: 24, ...body };
  let totalCount = null;
  let error = null;
  for (let page = 0; page < pages; page += 1) {
    const response = await postCatalog(current);
    if (response.error) {
      error = response.error;
      break;
    }
    const data = response.data;
    if (totalCount === null) totalCount = data.totalCount ?? null;
    pageCodes.push((data.items || []).map((item) => item.code));
    items.push(...(data.items || []));
    if (!data.hasMore || !data.nextCursor) break;
    current = { ...current, cursor: data.nextCursor, cursorField: data.cursorField || "" };
  }
  const seen = new Set();
  const duplicates = [];
  for (const item of items) {
    if (seen.has(item.code)) duplicates.push(item.code);
    seen.add(item.code);
  }
  return { items, pageCodes, totalCount, error, duplicates };
}

async function checkCatalogApi() {
  log("catalog api");
  const rows = [];
  const add = (name, ok, detail, hard = true) => {
    rows.push({ name, ok, detail });
    if (!ok) (hard ? fail : warn)("catalog-api", `${name}: ${detail}`);
  };
  for (const order of ["asc", "desc"]) {
    const list = await listCatalog({ sortOrder: order }, 3);
    if (list.error) {
      add(`sortOrder=${order}`, false, list.error);
      continue;
    }
    const prices = list.items.map(priceOf);
    const priced = prices.filter((price) => price !== null);
    const breaks = [];
    for (let i = 1; i < priced.length; i += 1) {
      if (order === "asc" ? priced[i] < priced[i - 1] : priced[i] > priced[i - 1]) breaks.push(`${priced[i - 1]} → ${priced[i]}`);
    }
    const firstNull = prices.indexOf(null);
    const pricedAfterNull = firstNull >= 0 && prices.slice(firstNull).some((price) => price !== null);
    add(`sortOrder=${order} монотонність ціни (${list.items.length} шт., ${list.pageCodes.length} стор.)`, !breaks.length, breaks.length ? `порушення: ${breaks.slice(0, 5).join(", ")}` : `від ${priced[0]} до ${priced.at(-1)} EUR`);
    add(`sortOrder=${order} товари без ціни після цінових`, !pricedAfterNull, pricedAfterNull ? "товар без ціни стоїть між ціновими" : "так", false);
    add(`sortOrder=${order} без дублікатів між сторінками`, !list.duplicates.length, list.duplicates.length ? list.duplicates.slice(0, 10).join(", ") : "так");
  }
  const stock = await listCatalog({ inStock: true }, 2);
  if (stock.error) add("inStock=true", false, stock.error);
  else {
    const outOfStock = stock.items.filter((item) => !(item.inStock === true || Number(item.quantity) > 0));
    add(`inStock=true лише в наявності (${stock.items.length} шт.)`, !outOfStock.length && stock.items.length > 0, outOfStock.length ? `не в наявності: ${outOfStock.slice(0, 10).map((item) => item.code).join(", ")}` : stock.items.length ? "так" : "порожньо");
  }
  const stockAsc = await listCatalog({ inStock: true, sortOrder: "asc" }, 1);
  if (!stockAsc.error) {
    const bad = stockAsc.items.filter((item) => !(item.inStock === true || Number(item.quantity) > 0));
    add(`inStock=true + sortOrder=asc (${stockAsc.items.length} шт.)`, !bad.length, bad.length ? bad.map((item) => item.code).join(", ") : "так");
  }
  const plain = await listCatalog({}, 4);
  if (plain.error) add("пагінація", false, plain.error);
  else {
    add(`пагінація без дублікатів (${plain.pageCodes.length} стор., ${plain.items.length} шт.)`, !plain.duplicates.length, plain.duplicates.length ? plain.duplicates.slice(0, 10).join(", ") : `totalCount ${plain.totalCount}`);
    add("сторінки непорожні", plain.pageCodes.every((codes) => codes.length > 0), plain.pageCodes.map((codes) => codes.length).join("/"));
  }
  // Producer filter: the first producer in the listing must be the only one returned.
  const producer = plain.items.find((item) => item.producer)?.producer;
  if (producer) {
    const filtered = await listCatalog({ producer }, 1);
    if (filtered.error) add(`producer=${producer}`, false, filtered.error);
    else {
      const other = filtered.items.filter((item) => item.producer !== producer);
      add(`producer=${producer} (${filtered.items.length} шт.)`, !other.length && filtered.items.length > 0, other.length ? `інші виробники: ${[...new Set(other.map((item) => item.producer))].join(", ")}` : "так", false);
    }
  }
  report.catalogApi = rows;
}

function readProduct(result) {
  const parsed = parseHtml(result.text || "");
  const nodes = parsed.jsonLd.flatMap((block) => [...jsonNodes(block)]);
  const product = nodes.find((node) => typeIs(node, "Product"));
  const offersRaw = product?.offers;
  const offer = Array.isArray(offersRaw) ? offersRaw[0] : offersRaw;
  const priceHtml = (result.text || "").match(/class="[^"]*product-purchase-price[^"]*"[^>]*>([\s\S]*?)<\/p>/);
  const stockHtml = (result.text || "").match(/data-stock="(in|order)"/);
  return {
    parsed,
    product,
    offer,
    jsonPrice: parseMoney(offer?.price ?? offer?.lowPrice),
    currency: offer?.priceCurrency ?? null,
    availability: String(offer?.availability ?? "").replace(/^https?:\/\/schema\.org\//, ""),
    pagePrice: priceHtml ? parseMoney(stripTags(priceHtml[1])) : null,
    pagePriceText: priceHtml ? stripTags(priceHtml[1]) : null,
    pageStock: stockHtml ? stockHtml[1] : null,
  };
}

const productCache = new Map();
async function fetchProduct(url) {
  if (!productCache.has(url)) productCache.set(url, fetchPage(toOrigin(url), { headers: { accept: "text/html" } }));
  return productCache.get(url);
}

async function checkProducts(productUrls) {
  log(`products (${PRODUCT_SAMPLE} of ${productUrls.length})`);
  const sample = pickRandom(productUrls, PRODUCT_SAMPLE);
  const rows = await Promise.all(
    sample.map(async (url) => {
      const result = await fetchProduct(url);
      const row = { url, status: result.status, ms: result.ms, retried: Boolean(result.retried), redirects: result.chain, issues: [], hard: [] };
      if (!result.ok || result.status !== 200 || result.chain.length) {
        row.hard.push(result.chain.length ? `редирект ${result.chain.map((hop) => hop.status).join("→")} → ${result.finalUrl} (${describe(result)})` : describe(result));
        return row;
      }
      const info = readProduct(result);
      const seo = pageSeo(result, info.parsed);
      Object.assign(row, {
        title: info.parsed.titles[0] || "",
        description: info.parsed.descriptions[0] || "",
        canonical: info.parsed.canonicals[0] || "",
        jsonName: info.product?.name || "",
        jsonPrice: info.jsonPrice,
        currency: info.currency,
        availability: info.availability,
        pagePrice: info.pagePrice,
        pageStock: info.pageStock,
      });
      if (info.parsed.canonicals.length !== 1 || !sameUrl(new URL(info.parsed.canonicals[0] || "", result.finalUrl).toString(), result.finalUrl)) row.hard.push(`canonical «${info.parsed.canonicals.join(" | ")}» ≠ URL`);
      if (!row.title) row.hard.push("немає title");
      if (!row.description) row.hard.push("немає meta description");
      if (seo.noindex) row.hard.push("noindex на товарі з sitemap");
      if (info.parsed.jsonLdErrors.length) row.hard.push("JSON-LD не парситься");
      // The page omits Product on purpose without a known photo (the feed
      // skips those too); checkFeed decides once the feed is known.
      if (!info.product) row.noProductSchema = true;
      else {
        if (!info.product.name) row.hard.push("Product без name");
        if (info.jsonPrice === null) row.hard.push("offers.price відсутня");
        if (info.currency !== "UAH") row.hard.push(`priceCurrency=${info.currency}`);
        if (!info.availability) row.hard.push("availability відсутня");
      }
      if (info.pagePrice === null) row.issues.push("ціну на сторінці не знайдено в HTML");
      else if (info.jsonPrice !== null && Math.abs(info.pagePrice - info.jsonPrice) > 0.5) row.hard.push(`ціна на сторінці ${info.pagePriceText} ≠ JSON-LD ${info.jsonPrice}`);
      if (info.pageStock && info.availability) {
        // Shelf stock must be InStock. "Під замовлення" may still be InStock:
        // offer-availability.ts reports supplier stock (supplierOrder) as
        // "in stock" for Google on purpose, so that case is only counted.
        if (info.pageStock === "in" && info.availability !== "InStock") row.hard.push(`на сторінці «В наявності», а JSON-LD ${info.availability}`);
        else if (info.pageStock === "order" && info.availability === "InStock") row.supplierInStock = true;
      } else if (!info.pageStock) row.issues.push("блок наявності не знайдено в HTML");
      row.issues.push(...seo.issues.filter((issue) => !/canonical|title: |meta description: /.test(issue)));
      return row;
    })
  );
  for (const row of rows) {
    for (const message of row.hard) fail("products", `${new URL(row.url).pathname}: ${message}`);
    for (const message of row.issues) warn("products", `${new URL(row.url).pathname}: ${message}`);
  }
  const supplier = rows.filter((row) => row.supplierInStock);
  if (supplier.length) {
    warn("products", `${supplier.length} товарів «Під замовлення» мають JSON-LD InStock (наявність у постачальника, offer-availability.ts) — перевірити, чи це бажано для Google`, supplier.map((row) => new URL(row.url).pathname));
  }
  for (const field of ["title", "description"]) {
    const groups = new Map();
    for (const row of rows) if (row[field]) groups.set(row[field], [...(groups.get(row[field]) || []), row.url]);
    for (const [value, urls] of groups) if (urls.length > 1) warn("products", `однаковий ${field} у ${urls.length} товарів: ${value.slice(0, 80)}`, urls);
  }
  report.products = rows;
}

let feedPathSet = null;
const productPath = (url) => {
  try {
    return decodeURI(new URL(url).pathname).replace(/\/$/, "");
  } catch {
    return url;
  }
};

// A product without Product JSON-LD is fine when it is also absent from the
// Merchant feed (no known photo); one that Merchant lists must carry it.
function resolveMissingProductSchema() {
  const missing = (report.products || []).filter((row) => row.noProductSchema);
  if (!missing.length) return;
  const inFeed = feedPathSet ? missing.filter((row) => feedPathSet.has(productPath(row.url))) : [];
  const outside = missing.filter((row) => !inFeed.includes(row));
  for (const row of inFeed) {
    row.hard.push("немає Product у JSON-LD, хоча товар є в Merchant feed");
    fail("products", `${productPath(row.url)}: немає Product у JSON-LD, хоча товар є в Merchant feed`);
  }
  if (outside.length) {
    warn("products", `${outside.length} товарів без Product JSON-LD${feedPathSet ? " і поза Merchant feed (очікувано без фото)" : " (фід недоступний для звірки)"}`, outside.map((row) => productPath(row.url)));
  }
}

function parseFeed(xml) {
  const items = [];
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = match[1];
    const tag = (name) => {
      const found = block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
      return found ? decodeEntities(found[1].trim()) : null;
    };
    items.push({ id: tag("g:id"), link: tag("link") || tag("g:link"), price: tag("g:price"), salePrice: tag("g:sale_price"), availability: tag("g:availability") });
  }
  return items;
}

async function checkFeed(productUrls) {
  log("merchant feed");
  const result = await request(`${ORIGIN}/google-merchant-feed.xml`, { timeout: FEED_TIMEOUT_MS, headers: { accept: "application/xml" } });
  const section = { url: `${ORIGIN}/google-merchant-feed.xml`, status: result.status, error: result.error || null, bytes: result.text ? Buffer.byteLength(result.text) : 0, ms: result.ms };
  report.feed = section;
  if (!result.ok || result.status !== 200) {
    fail("feed", `Merchant feed: ${describe(result)}`);
    return;
  }
  const items = parseFeed(result.text);
  section.items = items.length;
  if (!items.length) {
    fail("feed", "Merchant feed без товарів");
    return;
  }
  const normalize = (url) => {
    try {
      const parsed = new URL(url);
      return decodeURI(parsed.pathname).replace(/\/$/, "");
    } catch {
      return url;
    }
  };
  const sitemapPaths = new Set(productUrls.map(normalize));
  const feedPaths = new Map(items.filter((item) => item.link).map((item) => [normalize(item.link), item]));
  const feedIds = new Map();
  for (const item of items) feedIds.set(item.id, (feedIds.get(item.id) || 0) + 1);
  const duplicateIds = [...feedIds].filter(([, count]) => count > 1).map(([id]) => id);
  const inFeedNotSitemap = [...feedPaths.keys()].filter((p) => !sitemapPaths.has(p));
  const inSitemapNotFeed = [...sitemapPaths].filter((p) => !feedPaths.has(p));
  Object.assign(section, { uniqueLinks: feedPaths.size, duplicateIds: duplicateIds.length, inFeedNotSitemap: inFeedNotSitemap.length, inSitemapNotFeed: inSitemapNotFeed.length });
  report.feedDiff = { inFeedNotSitemap, inSitemapNotFeed };
  if (duplicateIds.length) warn("feed", `${duplicateIds.length} повторних g:id у фіді`, duplicateIds.slice(0, 10));
  if (inFeedNotSitemap.length) warn("feed", `${inFeedNotSitemap.length} товарів є у фіді, але немає в товарних sitemap`, inFeedNotSitemap.slice(0, 10));
  if (inSitemapNotFeed.length) warn("feed", `${inSitemapNotFeed.length} товарів є в sitemap, але немає у фіді`, inSitemapNotFeed.slice(0, 10));
  feedPathSet = new Set(feedPaths.keys());

  const sample = pickRandom(items.filter((item) => item.link), FEED_SAMPLE);
  const rows = [];
  for (const item of sample) {
    const page = await fetchProduct(item.link);
    const row = { id: item.id, link: item.link, feedPrice: item.salePrice || item.price, feedAvailability: item.availability, status: page.status, redirects: page.chain.length };
    if (!page.ok || page.status !== 200 || page.chain.length) {
      fail("feed", `${normalize(item.link)} з фіду: ${page.chain.length ? `редирект → ${page.finalUrl}` : describe(page)}`);
      rows.push(row);
      continue;
    }
    const info = readProduct(page);
    const feedPrice = parseMoney((item.salePrice || item.price || "").replace(/[A-Z]{3}/, ""));
    Object.assign(row, { pagePrice: info.jsonPrice, pageAvailability: info.availability });
    const feedIn = item.availability === "in stock";
    const ldIn = info.availability === "InStock";
    if (feedPrice === null || info.jsonPrice === null || Math.abs(feedPrice - info.jsonPrice) > 0.5) warn("feed", `${normalize(item.link)}: ціна у фіді ${row.feedPrice}, на сторінці ${info.jsonPrice}`);
    if (feedIn !== ldIn) warn("feed", `${normalize(item.link)}: наявність у фіді «${item.availability}», на сторінці ${info.availability}`);
    rows.push(row);
  }
  report.feedSample = rows;
}

async function checkBrowser(productUrls) {
  if (!RUN_BROWSER) {
    notes.push("Браузерна перевірка вимкнена (--no-browser).");
    return;
  }
  log("browser");
  let chromium;
  try {
    ({ chromium } = await import("./test-browser.mjs"));
  } catch (error) {
    notes.push(`Браузерна перевірка пропущена: Playwright недоступний (${error.message}).`);
    return;
  }
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
  } catch (error) {
    notes.push(`Браузерна перевірка пропущена: не вдалося запустити Chromium (${String(error.message).split("\n")[0]}). Встановіть: npx playwright install chromium.`);
    return;
  }
  // Analytics, ads and session recorders are blocked so the audit adds no
  // visits to GA4/Ads/Meta/Plerdy statistics.
  const blocked = /google-analytics\.com|googletagmanager\.com|googleadservices\.com|doubleclick\.net|google\.com\/(ccm|pagead|rmkt)|facebook\.(net|com)|connect\.facebook|plerdy|clarity\.ms|hotjar|tiktok/i;
  const product = productUrls[0] ? new URL(productUrls[0]).pathname : null;
  const targets = ["/", "/katalog", ...(product ? [product] : [])];
  const viewports = [
    { name: "mobile-390", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
    { name: "desktop-1366", viewport: { width: 1366, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 },
  ];
  const rows = [];
  try {
    for (const device of viewports) {
      const context = await browser.newContext({ viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch, deviceScaleFactor: device.deviceScaleFactor, userAgent: undefined, locale: "uk-UA" });
      await context.route("**/*", (route) => (blocked.test(route.request().url()) ? route.abort("blockedbyclient") : route.continue()));
      for (const target of targets) {
        const page = await context.newPage();
        const row = { device: device.name, path: target, consoleErrors: [], pageErrors: [], failedRequests: [], httpErrors: [], status: null, loadMs: null, horizontalOverflow: null };
        page.on("console", (message) => {
          // The audit itself blocks analytics and ad pixels: those show up
          // as ERR_BLOCKED_BY_CLIENT and are not errors of the site.
          if (message.type() === "error" && !/ERR_BLOCKED_BY_CLIENT/.test(message.text())) row.consoleErrors.push(message.text().slice(0, 300));
        });
        page.on("pageerror", (error) => row.pageErrors.push(String(error.message || error).slice(0, 300)));
        page.on("requestfailed", (req) => {
          const reason = req.failure()?.errorText || "";
          if (blocked.test(req.url()) || /ERR_BLOCKED_BY_CLIENT/.test(reason)) return;
          row.failedRequests.push(`${reason} ${req.url().slice(0, 200)}`);
        });
        page.on("response", (response) => {
          if (response.status() >= 400 && !blocked.test(response.url())) row.httpErrors.push(`${response.status()} ${response.url().slice(0, 200)}`);
        });
        const start = Date.now();
        try {
          const response = await page.goto(`${ORIGIN}${target}`, { waitUntil: "load", timeout: 45_000 });
          row.status = response?.status() ?? null;
          row.loadMs = Date.now() - start;
          await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
          await page.mouse.wheel(0, 1200).catch(() => {});
          await page.waitForTimeout(1500);
          row.horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth).catch(() => null);
        } catch (error) {
          row.pageErrors.push(`navigation: ${String(error.message).split("\n")[0]}`);
        }
        await page.close();
        rows.push(row);
        const label = `${device.name} ${target}`;
        if (row.status !== 200) fail("browser", `${label}: статус ${row.status}`);
        if (row.pageErrors.length) fail("browser", `${label}: ${row.pageErrors.length} JS-помилок`, row.pageErrors);
        // Aborted requests are usually cancelled prefetches when the page settles.
        const realFailures = row.failedRequests.filter((line) => !/ERR_ABORTED/.test(line));
        if (row.consoleErrors.length) warn("browser", `${label}: ${row.consoleErrors.length} console.error`, row.consoleErrors.slice(0, 5));
        if (realFailures.length) warn("browser", `${label}: ${realFailures.length} невдалих запитів`, realFailures.slice(0, 5));
        if (row.httpErrors.length) warn("browser", `${label}: ${row.httpErrors.length} відповідей ≥400`, row.httpErrors.slice(0, 5));
        if (row.horizontalOverflow > 1) warn("browser", `${label}: горизонтальна прокрутка ${row.horizontalOverflow}px`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  report.browser = rows;
}

function runPythonAudit() {
  if (!RUN_PYTHON) {
    notes.push("Python SEO-аудит вимкнено (--no-python).");
    return;
  }
  const check = spawnSync("python3", ["--version"], { encoding: "utf8" });
  if (check.status !== 0) {
    notes.push("Python SEO-аудит (scripts/audit-main-seo.py) пропущено: python3 недоступний.");
    return;
  }
  log("python main SEO audit");
  const out = path.join(OUT_DIR, "main-seo-audit.json");
  const run = spawnSync("python3", ["-I", path.join(ROOT, "scripts", "audit-main-seo.py"), "--base", ORIGIN, "--out", out, "--workers", "2"], { encoding: "utf8", timeout: 6 * 60_000, cwd: ROOT });
  if (run.status !== 0 || !existsSync(out)) {
    warn("python-seo", `audit-main-seo.py завершився з кодом ${run.status}: ${(run.stderr || run.error?.message || "").slice(-300)}`);
    return;
  }
  const lines = (run.stdout || "").split("\n").filter((line) => line.startsWith("{"));
  const rows = lines.map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
  const withIssues = rows.filter((row) => row.issues?.length);
  report.pythonSeo = { pages: rows.length, withIssues: withIssues.length, file: path.relative(ROOT, out), issues: withIssues };
  for (const row of withIssues) {
    if (row.issues.some((issue) => /Серверна помилка/.test(issue))) fail("python-seo", `${row.path}: ${row.issues.join("; ")}`);
    else warn("python-seo", `${row.path}: ${row.issues.join("; ")}`);
  }
}

// ---- Output -----------------------------------------------------------------

const csvCell = (value) => {
  const text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[",\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const toCsv = (rows, columns) => [columns.join(","), ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(","))].join("\n") + "\n";
const md = (value) => String(value ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");

function buildSummary(durationMs) {
  const lines = [];
  const recovered = retryLog.filter((item) => item.recovered);
  const failedTwice = retryLog.filter((item) => !item.recovered);
  lines.push(`# Перевірка production: ${ORIGIN}`, "");
  lines.push(`- Початок: ${startedAt.toISOString()}; тривалість: ${(durationMs / 1000).toFixed(0)} с; запитів: ${stats.requests}.`);
  lines.push(`- Результат: **${hardFailures.length ? `${hardFailures.length} критичних помилок` : "критичних помилок немає"}**, попереджень: ${warnings.length}.`);
  lines.push(`- Повторні спроби: ${recovered.length} запитів упали з першого разу й пройшли з другого; ${failedTwice.length} упали двічі.`);
  lines.push("- Режим: лише читання (GET сторінок/XML і публічний POST /api/catalog-page). Без входу, форм, замовлень і записів.", "");

  if (hardFailures.length) {
    lines.push("## Критичні помилки", "");
    for (const item of hardFailures) lines.push(`- [${item.section}] ${md(item.message)}${item.details ? `\n  - ${[].concat(item.details).slice(0, 8).map((d) => md(typeof d === "string" ? d : JSON.stringify(d))).join("\n  - ")}` : ""}`);
    lines.push("");
  }
  if (warnings.length) {
    lines.push("## Попередження", "");
    for (const item of warnings) lines.push(`- [${item.section}] ${md(item.message)}`);
    lines.push("");
  }
  if (notes.length) {
    lines.push("## Примітки", "", ...notes.map((note) => `- ${note}`), "");
  }

  if (report.search) {
    lines.push("## Контрольні пошукові запити", "", "| Запит | Режим | К-сть | article | name-list | analog | partial | unexplained |", "|---|---|---|---|---|---|---|---|");
    for (const row of report.search) {
      const count = (reason) => row.items.filter((item) => item.reason === reason).length;
      lines.push(`| \`${md(row.query)}\` | ${row.purpose} | ${row.error ? `помилка: ${md(row.error)}` : row.count} | ${count("article")} | ${count("name-list")} | ${count("analog")} | ${count("partial")} | ${count("unexplained")} |`);
    }
    lines.push("", "Причини: `article` — власний артикул дорівнює запиту; `name-list` — назва містить точний номер у списку «(...)»; `analog` — підтверджений аналог точного збігу; `partial` — лише частковий номер (помилка); `unexplained` — не пояснюється видимими даними (можливо реєстр аналогів 1С).", "");
    for (const row of report.search.filter((r) => r.purpose === "catalog")) {
      lines.push(`### \`${md(row.query)}\` (catalog, ${row.count})`, "");
      if (!row.items.length) lines.push("_порожньо_", "");
      for (const item of row.items) lines.push(`- ${item.flagged ? "**⚠ " : ""}${md(item.code)} · ${md(item.article)} · ${md(item.reason)}${item.flagged ? "**" : ""} — ${md(item.detail)} — ${md(item.name).slice(0, 110)}`);
      lines.push("");
    }
  }
  if (report.catalogApi) {
    lines.push("## Фільтри, сортування, пагінація (/api/catalog-page)", "", "| Перевірка | OK | Деталі |", "|---|---|---|");
    for (const row of report.catalogApi) lines.push(`| ${md(row.name)} | ${row.ok ? "так" : "**ні**"} | ${md(row.detail)} |`);
    lines.push("");
  }
  if (report.pages) {
    lines.push("## Основні сторінки", "", "| Шлях | Статус | мс | Title | SEO-зауваження |", "|---|---|---|---|---|");
    for (const row of report.pages) lines.push(`| ${md(row.path)} | ${row.status || md(row.error)}${row.redirects?.length ? ` (редирект ×${row.redirects.length})` : ""}${row.retried ? " (повтор)" : ""} | ${row.ms ?? ""} | ${md(row.title || "").slice(0, 70)} | ${md((row.seoIssues || []).join("; "))} |`);
    lines.push("");
  }
  if (report.redirects) {
    lines.push("## Редиректи", "", "| Звідки | Очікування | Ланцюжок | Фінал | OK |", "|---|---|---|---|---|");
    for (const row of report.redirects) lines.push(`| ${md(row.from)} | ${md(row.expected)} | ${md(row.chain.map((hop) => `${hop.status} → ${hop.to}`).join(" ; ") || "—")} | ${row.finalStatus} | ${row.ok ? "так" : "ні"} |`);
    lines.push("");
  }
  if (report.products) {
    const bad = report.products.filter((row) => row.hard.length);
    lines.push(`## Товари (вибірка ${report.products.length})`, "", `Проблемних: ${bad.length}. Деталі — products.csv.`, "");
    for (const row of bad) lines.push(`- ${md(new URL(row.url).pathname)}: ${md(row.hard.join("; "))}`);
    lines.push("");
  }
  if (report.sitemaps) {
    const totals = report.sitemaps.totals || {};
    lines.push("## Sitemap", "", `Файлів: ${totals.sitemaps ?? 0}; записів: ${totals.entries ?? 0}; унікальних: ${totals.unique ?? 0}; дублікатів: ${totals.duplicates ?? 0}; товарних URL: ${totals.product ?? 0}.`, "", "| Sitemap | Статус | Записів |", "|---|---|---|");
    for (const child of report.sitemaps.children) lines.push(`| ${md(new URL(child.url).pathname)} | ${child.status || md(child.error)}${child.retried ? " (повтор)" : ""} | ${child.entries} |`);
    lines.push("");
  }
  if (report.feed) {
    const feed = report.feed;
    lines.push("## Google Merchant feed", "", `- ${feed.url}: ${feed.status || feed.error}, ${(feed.bytes / 1e6).toFixed(1)} МБ, ${feed.ms} мс; товарів: ${feed.items ?? "—"}.`);
    if (feed.items) lines.push(`- Є у фіді, немає в sitemap: ${feed.inFeedNotSitemap}; є в sitemap, немає у фіді: ${feed.inSitemapNotFeed}; повторних g:id: ${feed.duplicateIds}. Списки — feed-sitemap-diff.csv.`);
    if (report.feedSample) {
      lines.push("", "| Товар | Фід: ціна | Сторінка: ціна | Фід: наявність | Сторінка: наявність |", "|---|---|---|---|---|");
      for (const row of report.feedSample) lines.push(`| ${md(row.id)} | ${md(row.feedPrice)} | ${row.pagePrice ?? "—"} | ${md(row.feedAvailability)} | ${md(row.pageAvailability ?? row.status)} |`);
    }
    lines.push("");
  }
  if (report.browser) {
    lines.push("## Браузер (Playwright)", "", "| Пристрій | Шлях | Статус | load мс | JS-помилки | console.error | невдалі запити | ≥400 |", "|---|---|---|---|---|---|---|---|");
    for (const row of report.browser) lines.push(`| ${row.device} | ${md(row.path)} | ${row.status} | ${row.loadMs ?? "—"} | ${row.pageErrors.length} | ${row.consoleErrors.length} | ${row.failedRequests.length} | ${row.httpErrors.length} |`);
    lines.push("", "Аналітика й рекламні пікселі в браузерній перевірці заблоковані, щоб не додавати візитів у статистику.", "");
  }
  if (report.pythonSeo) lines.push("## Python SEO-аудит", "", `Сторінок: ${report.pythonSeo.pages}; із зауваженнями: ${report.pythonSeo.withIssues}. Файл: ${report.pythonSeo.file}.`, "");
  if (retryLog.length) {
    lines.push("## Повторні спроби", "", "| Результат | Метод | URL | 1-ша спроба | 2-га спроба |", "|---|---|---|---|---|");
    for (const row of retryLog) lines.push(`| ${row.recovered ? "пройшов з повтору" : "**упав двічі**"} | ${row.method} | ${md(row.url)} | ${md(row.first)} | ${md(row.second)} |`);
    lines.push("");
  }
  return lines.join("\n");
}

async function writeReports(durationMs) {
  await mkdir(OUT_DIR, { recursive: true });
  const summary = {
    ...report,
    finishedAt: new Date().toISOString(),
    durationMs,
    stats,
    hardFailures,
    warnings,
    notes,
    retries: { recoveredOnRetry: retryLog.filter((r) => r.recovered), failedTwice: retryLog.filter((r) => !r.recovered) },
  };
  const searchRows = (report.search || []).flatMap((row) =>
    row.items.length ? row.items.map((item) => ({ query: row.query, purpose: row.purpose, count: row.count, ...item })) : [{ query: row.query, purpose: row.purpose, count: row.count, reason: row.error ? `error: ${row.error}` : "empty" }]
  );
  const diffRows = [
    ...(report.feedDiff?.inFeedNotSitemap || []).map((p) => ({ side: "in-feed-not-sitemap", path: p })),
    ...(report.feedDiff?.inSitemapNotFeed || []).map((p) => ({ side: "in-sitemap-not-feed", path: p })),
  ];
  await Promise.all([
    writeFile(path.join(OUT_DIR, "summary.md"), buildSummary(durationMs)),
    writeFile(path.join(OUT_DIR, "results.json"), JSON.stringify(summary, null, 2) + "\n"),
    writeFile(path.join(OUT_DIR, "search.csv"), toCsv(searchRows, ["query", "purpose", "count", "code", "article", "producer", "reason", "flag", "detail", "name"])),
    writeFile(path.join(OUT_DIR, "products.csv"), toCsv((report.products || []).map((row) => ({ ...row, hard: row.hard.join("; "), issues: row.issues.join("; ") })), ["url", "status", "ms", "jsonPrice", "pagePrice", "currency", "availability", "pageStock", "supplierInStock", "noProductSchema", "title", "description", "hard", "issues"])),
    writeFile(path.join(OUT_DIR, "sitemaps.csv"), toCsv(report.sitemaps?.children || [], ["url", "kind", "status", "entries", "withinDuplicates", "isUrlset", "retried", "error"])),
    writeFile(path.join(OUT_DIR, "feed-sitemap-diff.csv"), toCsv(diffRows, ["side", "path"])),
    writeFile(path.join(OUT_DIR, "retries.csv"), toCsv(retryLog, ["recovered", "method", "url", "first", "second"])),
    writeFile(path.join(OUT_DIR, "issues.csv"), toCsv([...hardFailures.map((i) => ({ level: "fail", ...i })), ...warnings.map((i) => ({ level: "warn", ...i }))], ["level", "section", "message", "details"])),
  ]);
}

async function main() {
  log(`origin ${ORIGIN}`);
  await mkdir(OUT_DIR, { recursive: true });
  const sections = [
    ["sitemaps", async () => (report.sitemapData = await checkSitemaps())],
    ["pages", () => checkMainPages(report.sitemapData?.byKind || {})],
    ["redirects", checkRedirects],
    ["search", checkSearch],
    ["catalog-api", checkCatalogApi],
    ["products", () => checkProducts(report.sitemapData?.productUrls || [])],
    ["feed", () => checkFeed(report.sitemapData?.productUrls || [])],
    ["product-schema", resolveMissingProductSchema],
    ["browser", () => checkBrowser(pickRandom(report.sitemapData?.productUrls || [], 1))],
    ["python-seo", runPythonAudit],
  ];
  for (const [name, run] of sections) {
    try {
      await run();
    } catch (error) {
      fail(name, `розділ упав: ${error?.stack?.split("\n").slice(0, 2).join(" ") || error}`);
    }
  }
  delete report.sitemapData;
  const durationMs = Date.now() - startedAt.getTime();
  await writeReports(durationMs);
  const recovered = retryLog.filter((r) => r.recovered).length;
  log(`done: ${hardFailures.length} hard failures, ${warnings.length} warnings, retries recovered ${recovered}, failed twice ${retryLog.length - recovered}`);
  log(`report: ${path.relative(ROOT, OUT_DIR)}/summary.md`);
  process.exitCode = hardFailures.length ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});
