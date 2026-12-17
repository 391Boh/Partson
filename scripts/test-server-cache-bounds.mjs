import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "./preload.cjs";

const load = createRequire(import.meta.url);
const { BoundedMap } = load("../app/lib/bounded-map.ts");
const { routeSuccessCache, clearCatalogPageRouteCache } = load("../app/lib/catalog-page-route-cache.ts");
const { routeMissCache, routeImageHitCache, pruneRouteImageHitCache } = load("../app/lib/product-image-route-cache.ts");

const small = new BoundedMap(2);
small.set("first", 1).set("second", 2).set("first", 3).set("third", 4);
assert.deepEqual([...small], [["first", 3], ["third", 4]], "rewrites refresh eviction order");
assert.throws(() => new BoundedMap(0), RangeError);

const expiry = Date.now() + 60_000;
const photo = { buffer: Buffer.from("photo"), contentType: "image/webp" };
for (let i = 0; i < 10_000; i++) {
  routeSuccessCache.set(String(i), { freshUntil: expiry, staleUntil: expiry, value: { items: [] } });
  routeMissCache.set(String(i), expiry);
  routeImageHitCache.set(String(i), { expiresAt: expiry, value: photo });
}
assert.equal(routeSuccessCache.size, 512);
assert.equal(routeMissCache.size, 4096);
assert.equal(routeImageHitCache.size, 512, "batch writes must be bounded even without route reads");
routeImageHitCache.set("expired", { expiresAt: 0, value: photo });
pruneRouteImageHitCache();
assert.equal(routeImageHitCache.has("expired"), false);
for (const cache of [routeSuccessCache, routeMissCache, routeImageHitCache]) {
  assert.equal(cache.has("0"), false);
  assert.equal(cache.has("9999"), true);
}
assert.equal(clearCatalogPageRouteCache(), 512);
assert.equal(routeSuccessCache.size, 0);
console.log("PASS bounded catalog responses, photo misses and admin invalidation");
