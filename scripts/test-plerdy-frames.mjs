import assert from "node:assert/strict";
import { createRequire } from "node:module";

// The test runner starts each script in its own process. The app only sets
// security headers in production. Load Next's runtime before its route tester.
process.env.NODE_ENV = "production";
const load = createRequire(import.meta.url);
load("next/dist/server/node-environment");
const { unstable_getResponseFromNextConfig } = load("next/experimental/testing/server");
const nextConfig = await load("../next.config.ts").default;

async function headers(path) {
  const response = await unstable_getResponseFromNextConfig({
    url: new URL(path, "https://partson.shop").href,
    nextConfig,
  });
  return response.headers;
}

const baseline = await headers("/api/account");
const policy = baseline.get("content-security-policy");
assert.deepEqual(policy.match(/frame-ancestors [^;]+/g), ["frame-ancestors 'self'"]);
const publicPolicy = policy.replace("frame-ancestors 'self'", "frame-ancestors 'self' https://app.plerdy.com");

for (const path of [
  "/", "/katalog?search=AD030213", "/product/tros-ad030213", "/auto", "/auto/audi",
  "/auto/audi/a4", "/groups", "/groups/filtry/olyva", "/manufacturers/bosch",
  "/inform/delivery", "/blog", "/blog/article", "/authors/partson", "/partnership",
  "/telegram", "/pidbir-za-vin", "/nove-nadkhodzhennya", "/oferta", "/editorial-policy",
]) {
  const h = await headers(path);
  assert.equal(h.get("content-security-policy"), publicPolicy, path);
  // Plerdy refuses a page that sends X-Frame-Options; frame-ancestors guards it.
  assert.equal(h.get("x-frame-options"), null, path);
  assert.equal(h.get("cross-origin-resource-policy"), "same-site", path);
}

for (const path of [
  "/api/auth", "/api/admin/orders", "/reset-password", "/success", "/__health",
  "/admin", "/checkout", "/account", "/unknown", "/_next/static/chunks/app.js",
  "/auto/audi/opengraph-image/card", "/product-image/123/photo/test.webp",
  "/product/tros-ad030213/extra", "/katalog/x", "/blog/a/b", "/authors/other", "/opengraph-partson-v4.jpg",
  "/fonts/inter.woff2", "/robots.txt", "/sitemap.xml", "/telegramx", "/partnership/apply",
]) {
  const h = await headers(path);
  assert.equal(h.get("content-security-policy"), policy, path);
  assert.equal(h.get("x-frame-options"), "SAMEORIGIN", path);
}
assert.equal((await headers("/product-image/123/photo/test.webp")).get("cross-origin-resource-policy"), "cross-origin");
console.log("Plerdy frame permissions passed for the storefront, private routes and public images.");
