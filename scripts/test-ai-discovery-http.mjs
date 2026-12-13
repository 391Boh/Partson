import assert from "node:assert/strict";
import { chromium } from "./test-browser.mjs";

assert(process.env.TEST_ORIGIN, "Choose a preview with TEST_ORIGIN");
const origin = new URL(process.env.TEST_ORIGIN).origin;
const canonical = new URL(process.env.TEST_SITE_URL || "https://partson.shop").origin;
const guides = [["/llms.txt", "describedby"], ["/llms-full.txt", "help"]];

async function request(path, method = "GET") {
  const response = await fetch(origin + path, { method, redirect: "manual", signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, method + " " + path);
  assert.match(response.headers.get("content-type"), /^text\/plain\b/i);
  assert.doesNotMatch(response.headers.get("x-robots-tag") || "", /noindex/i);
  return response;
}

for (const [path] of guides) {
  for (const method of ["GET", "HEAD"]) {
    const response = await request(path, method);
    assert(response.headers.get("link")?.includes(`<${canonical}${path}>; rel="canonical"`), path);
    if (method === "GET") assert.match(await response.text(), /^# PartsON/);
  }
}

const robots = await (await request("/robots.txt")).text();
for (const agent of ["OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "PerplexityBot"]) {
  const group = robots.split(/\r?\n\s*\r?\n/).find(block => block.includes("User-Agent: " + agent));
  assert(group && /^Allow: \/$/m.test(group) && !/^Disallow: \/$/m.test(group), agent);
}
assert(robots.includes("Sitemap: " + canonical + "/sitemap.xml"));

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ javaScriptEnabled: false });
  for (const path of ["/", "/groups"]) {
    const response = await page.goto(origin + path, { waitUntil: "domcontentloaded" });
    assert.equal(response.status(), 200, path);
    const href = await page.locator('link[rel="canonical"]').getAttribute("href");
    assert.equal(new URL(href).href, canonical + path);
    for (const [href, rel] of guides) {
      assert.equal(await page.locator(`head link[rel="${rel}"][href="${href}"]`).count(), 1, href);
    }
    const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
    assert(blocks.length > 0, path + " has structured data");
    for (const block of blocks) JSON.parse(block);
  }
  console.log("PASS public AI guides, crawler rules, canonical links and server-rendered JSON-LD");
} finally {
  await browser.close();
}
