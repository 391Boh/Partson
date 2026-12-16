import assert from "node:assert/strict";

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
globalThis.fetch = async (url, options) => {
  assert.equal(new URL(url).origin, origin);
  assert.ok(["error", "manual"].includes(options.redirect));
  const path = url.slice(origin.length);
  requests.push(path);
  return new Response(responses[path] || "ok");
};

async function run(...args) {
  process.argv = ["node", "warm-product-pages.mjs", "--base=" + origin, "--concurrency=1", ...args];
  requests.length = 0;
  await import("./warm-product-pages.mjs?" + args.join("&"));
  return requests;
}
const products = [productXml, "/product/1", "/img?a=1&b=2"];
assert.deepEqual(await run(), ["/sitemap.xml", ...products]);
assert.deepEqual(await run("--all"), ["/sitemap.xml", "/auto-sitemap.xml", productXml, "/auto", ...products.slice(1)]);
assert.deepEqual(await run("--all", "--limit=1"), ["/sitemap.xml", "/auto-sitemap.xml", "/auto"]);
assert.deepEqual(await run("--no-images"), ["/sitemap.xml", productXml, "/product/1"]);
assert.deepEqual(await run("--sections=auto"), ["/sitemap.xml", "/auto-sitemap.xml", "/auto"]);
