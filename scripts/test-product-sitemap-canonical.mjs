import { isIndexableProduct } from '../app/lib/product-indexing.ts';
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { buildProductPath } from "../app/lib/product-url.ts";

const product = (code, article, name = "Фільтр оливи") => ({ code, article, name, producer: "TEST", priceEuro: 10, quantity: 0, hasPhoto: true });
let entries = [product("A", "A1"), product("B", "B1"), product("C", "C1"), product("DUPLICATE-A", "A1"),
  { ...product("NO-PHOTO", "PHOTO"), hasPhoto: false }, { ...product("NO-PRICE", "PRICE"), priceEuro: 0 }];
entries[0].gtin = "4006381333931";
let now = 1_000_000;
let reads = 0;
const env = { PRODUCT_SITEMAP_MAX_ITEMS: "2", PRODUCT_SITEMAP_PARTITIONS: "2" };
let scans = 0;
const catalog = {
  fetchCatalogProductsByQuery: async options => {
    scans++;
    assert.equal(options.includeDescription, true);
    return { items: entries, hasMore: false, nextCursor: "" };
  },
};
const api = {};
vm.runInNewContext(ts.transpileModule(readFileSync("app/lib/product-sitemap.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: api, console, setTimeout, clearTimeout, Date: { now: () => now },
  process: { env },
  require: name => {
    if (name === "node:fs/promises") return { readFile: async () => { reads++; return JSON.stringify({ entries }); } };
    if (name === "app/lib/catalog-server") return catalog;
    if (name === "app/lib/product-indexing") return { isIndexableProduct };
    if (name === "app/lib/product-url") return { buildProductPath };
    if (name === "app/lib/public-catalog-product") return { isPublicCatalogProduct: item => item.hasPhoto === true && item.priceEuro > 0 };
    throw new Error(name);
  },
});
assert.equal((await api.getAllProductSitemapEntries()).length, 4, "Exact-code source retains both 1C records");
const ids = await api.getPricedProductSitemapIds();
assert.equal(ids.length, 2);
const batches = await Promise.all(ids.map(({ id }) => api.getPricedProductEntriesBySitemapId(id)));
const canonical = batches.flat().map(buildProductPath);
assert.equal(canonical.length, 3);
assert.equal(new Set(canonical).size, canonical.length, "Canonical duplicates are removed across chunks");
assert.equal(batches.flat().find(item => item.code === "A").gtin, entries[0].gtin, "Keep barcodes for the Product schema on snapshot reads");
assert(!batches.flat().some(item => item.code === "DUPLICATE-A"), "The first record owns a shared canonical URL");
assert.equal((await api.getAllProductSitemapEntries()).length, 4, "Sitemap deduplication does not mutate the source snapshot");
const warmReads = reads;
await api.getPricedProductSitemapIds();
assert.equal(reads, warmReads, "Warm sitemap requests reuse one snapshot");
entries = [...entries, product("NEW", "NEW1", "Новий товар")];
now += 300_001;
const refreshed = await api.getAllPricedProductSitemapEntries();
assert.equal(refreshed.length, 4);
assert(refreshed.some(item => item.code === "NEW"), "A refreshed snapshot exposes newly imported products");
assert(!refreshed.some(item => item.code === "NO-PHOTO" || item.code === "NO-PRICE"));
console.log("PASS canonical sitemap: unique URLs across chunks, preserved exact-code source, public product gate, warm reuse and new-product refresh.");

const candidate = { ...product("G1", "GDB311"), quantity: 3, hasPhoto: false };
const fitted = { ...candidate, fitment: "AUDI A4 B5 (8D2)" };
assert.equal(isIndexableProduct(product("P", "A1")), true, "priced catalog photo remains eligible");
assert.equal(isIndexableProduct(fitted), true);
assert.equal(isIndexableProduct(candidate), false);
assert.equal(isIndexableProduct({ ...fitted, priceEuro: null }), false);
assert.equal(isIndexableProduct({ ...fitted, priceEuro: 0, hasPhoto: true }), false);
for (const change of [{ quantity: 0 }, { article: "" }, { producer: "NO BRAND" }, { producer: "-" }]) {
  assert.equal(isIndexableProduct({ ...fitted, ...change }), false);
}
assert.equal(isIndexableProduct({ ...candidate, description: "Деталь\nOE: 1K0615301" }), true);
assert.equal(isIndexableProduct({ ...candidate, description: "Опис ".repeat(25) }), true);
assert.equal(isIndexableProduct({ ...candidate, description: " <br> ".repeat(80) }), false);
entries = [...entries, fitted, { ...candidate, code: "G2", article: "GDB312" }];
now += 300_001;
assert.ok((await api.getAllPricedProductSitemapEntries()).some(entry => entry.code === "G1"));
assert.ok(!(await api.getAllPricedProductSitemapEntries()).some(entry => entry.code === "G2"));
assert.ok(!(await api.getAllProductSitemapEntries()).some(entry => entry.code === "G1"));
env.PRODUCT_SITEMAP_DISABLE_CACHE = "1";
entries = [
  { ...candidate, description: "Колодки\nOE: 1K0615301" },
  { ...candidate, code: "G2", description: "Немає даних" },
  { ...candidate, code: "G3", description: "AUDI A4 B5 (8D2)", quantity: 0 },
  product("G4", "GDB311"),
];
const generated = await api.getAllProductSitemapEntries({ includeSearchOnly: true });
assert.equal(scans, 1, "No extra 1C request per product");
assert.equal(Array.from(generated, entry => entry.code).join(","), "G4,G1");
assert.equal(generated[1].fitment, "Колодки");
assert.equal(generated[1].hasSeoDetails, true, "OE evidence on line two survives compact snapshots");
assert.equal(isIndexableProduct(generated[1]), true);
console.log("PASS search-only products require stock, identity, price and substantive content.");
