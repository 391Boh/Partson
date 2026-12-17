import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prioritizeByClicks } from "./warm-gsc-priority.mjs";

const origin = "http://127.0.0.1:38742";
const live = "https://partson.shop";
const productXml = "/product/sitemap/0.xml";
const index = [productXml, "/auto-sitemap.xml"]
  .map(path => `<sitemap><loc>${live}${path}</loc></sitemap>`).join("");
const entry = path => `<url><loc>${live}${path}</loc><image:image><image:loc>${live}/img?a=1&amp;b=2</image:loc></image:image></url>`;
const responses = {
  "/sitemap.xml": index,
  "/auto-sitemap.xml": entry("/auto") + entry("/auto"),
  [productXml]: entry("/product/1"),
};
const requests = [];
const requestTimes = [];
globalThis.fetch = async (url, options) => {
  assert.equal(new URL(url).origin, origin);
  assert.ok(["error", "manual"].includes(options.redirect));
  const path = url.slice(origin.length);
  requests.push(path);
  requestTimes.push(performance.now());
  return new Response(responses[path] || "ok");
};

async function run(...args) {
  process.argv = ["node", "warm-product-pages.mjs", "--base=" + origin, "--concurrency=1", ...args];
  requests.length = requestTimes.length = 0;
  await import("./warm-product-pages.mjs?" + args.join("&"));
  return [...requests];
}
const products = [productXml, "/product/1", "/img?a=1&b=2"];
assert.deepEqual(await run(), ["/sitemap.xml", ...products]);
assert.deepEqual(await run("--all"), ["/sitemap.xml", "/auto-sitemap.xml", productXml, "/auto", ...products.slice(1)]);
assert.deepEqual(await run("--all", "--limit=1"), ["/sitemap.xml", "/auto-sitemap.xml", "/auto"]);
assert.deepEqual(await run("--no-images"), ["/sitemap.xml", productXml, "/product/1"]);
assert.deepEqual(await run("--sections=auto"), ["/sitemap.xml", "/auto-sitemap.xml", "/auto"]);

assert.deepEqual(await run("--all", "--offset=1", "--limit=1"), ["/sitemap.xml", "/auto-sitemap.xml", ...products]);
assert.deepEqual(await run("--all", "--start=1", "--no-images"), ["/sitemap.xml", "/auto-sitemap.xml", productXml, "/product/1"]);
assert.deepEqual(await run("--all", "--offset=2"), ["/sitemap.xml", "/auto-sitemap.xml", productXml]);
await assert.rejects(run("--offset=1", "--start=1"), /either/);
for (const option of ["--delay-ms=0.1", "--delay-ms=2147483648", "--offset=-1", "--start=", "--limit=NaN"]) {
  await assert.rejects(run(option), /integer/);
  assert.equal(requests.length, 0);
}
const dir = await mkdtemp(path.join(tmpdir(), "partson-gsc-"));
try {
  const csv = path.join(dir, "Pages.csv");
  await writeFile(csv, [
    "\uFEFFСторінки,Кліки,Покази,CTR,Позиція",
    `"${live}/auto",2,8,"25,0%",5`,
    `"${live}/product/1","10",100,10%,3`,
    "https://elsewhere.invalid/not-in-sitemap,500,500,100%,1",
  ].join("\r\n"));
  const ranked = ["--all", "--gsc", csv];
  assert.deepEqual(await run(...ranked, "--limit=1"), ["/sitemap.xml", "/auto-sitemap.xml", ...products]);
  assert.deepEqual(await run(...ranked, "--offset=1"), ["/sitemap.xml", "/auto-sitemap.xml", productXml, "/auto"]);
  assert.deepEqual(await run(...ranked, "--delay-ms=30"), ["/sitemap.xml", "/auto-sitemap.xml", ...products, "/auto"]);
  assert.ok(requestTimes.at(-1) - requestTimes.at(-2) >= 25, "delay follows image completion");
  await writeFile(csv, "URL;Clicks;Impressions\nhttps://partson.shop/other;11;20");
  await assert.rejects(prioritizeByClicks([{page: origin+"/auto"}], csv), /No GSC URLs/);
} finally {
  await rm(dir, { recursive: true, force: true });
}

// Let the second worker complete 100 pages while the first is still waiting.
const originalFetch = globalThis.fetch;
const { log, warn } = console;
const originalExitCode = process.exitCode;
const slow = Promise.withResolvers();
const progress = [];
const failures = [];
try {
  responses[productXml] = Array.from({ length: 102 }, (_, i) => entry("/product/" + i)).join("");
  globalThis.fetch = async (url, options) => {
    if (url === origin + "/product/1") return slow.promise;
    if (url === origin + "/product/7") return new Response(null, { status: 404 });
    return originalFetch(url, options);
  };
  console.log = line => {
    if (line.includes("resume")) {
      progress.push(line.trim());
      slow.resolve(new Response("ok"));
    }
  };
  console.warn = line => failures.push(line);
  await run("--offset=1", "--concurrency=2", "--no-images", "--delay-ms=0");
  assert.deepEqual(progress, ["100/101 · resume --offset=1", "101/101 · resume --offset=102"]);
  assert.equal(process.exitCode, 1);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /retry --offset=7 --limit=1/);
} finally {
  globalThis.fetch = originalFetch;
  console.log = log;
  console.warn = warn;
  process.exitCode = originalExitCode;
}
console.log("PASS page order, deduplication, delays, concurrent resume, retries and local GSC priority");
