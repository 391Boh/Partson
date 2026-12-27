import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { loadCatalogSearch } from "./lib/catalog-search-harness.mjs";

const product = (code, article, name = "Фільтр", producer = "FILTRON", price = 10) => ({
  Код: code, НомерПоКаталогу: article, Наименование: name,
  ПроизводительНаименование: producer, ЦінаПрод: price, Кількість: 2,
  Описание: "VW GOLF IV 1.6 1997-2004", Группа: "Фільтри", Подгруппа: "Оливні",
});
// More than a complete upstream batch of excluded variants precedes the hits.
const products = [
  ...Array.from({ length: 70 }, (_, i) => product(
    String(i).padStart(4, "0"), `OP570/${i + 1}`, `Фільтр OP570/${i + 1}`
  )),
  product("0100", "OP570", "Фільтр FILTRON OP570 (AN600/OP570/1)", "FILTRON", 30),
  product("0101", "AN600", "Елемент оливний", "OTHER", 20),
  product("0102", "OP570OF", "Фільтр FILTRON", "FILTRON", 5),
  product("0103", "REF-600", "Фільтр (OP570/1)", "OTHER", 15),
  product("0104", "OP570\\99", "Фільтр OP570\\99"),
  product("0105", "SIZE.570", "Фільтр", "OTHER"),
  product("0106", "ITEM-570", "Фільтр", "OTHER"),
  product("0200", "op570/1", "Фільтр", "OTHER", 5),
  product("0201", "OP 570 / 1", "Фільтр", "OTHER", 20),
  // AP149/1 occurs only in cross-reference lists, as in the catalog.
  product("0300", "AP149", "Елемент"),
  product("0301", "LX684", "Елемент (AP149/1/WH100)", "MAHLE"),
  product("0302", "AF1612", "Елемент (AP 149 / 1 / LX684)", "ALPHA"),
  product("0303", "WH100", "Елемент (OTHER123)"),
  product("0304", "OTHER123", "Елемент"),
  product("0305", "AP149/10", "Елемент"),
  product("0306", "LX2093", "Елемент (AP149/10)"),
  product("0307", "AP1491", "Елемент"),
  product("0308", "AP14/91", "Елемент"),
  product("0309", "NOISE", "Елемент AP149/1"),
  product("0310", "AP149/2-2X", "Елемент"),
  product("0311", "AF1846", "Елемент (LX925/S/ AP149/2-2X)"),
];
const calls = [];
const api = loadCatalogSearch(async (endpoint, { body }) => {
  calls.push({ endpoint, body });
  if (body.Дія === "НомериДляПошуку") {
    return { status: 200, text: JSON.stringify({ success: true, groups: [
      { n: ["REG 123 / 1", "LX684"], c: ["0302"] },
      { n: ["REG1231", "OTHER123"], c: ["0304"] },
      { n: ["AP149/1", "AP149/10", "LX2093"], c: ["0306"] },
    ] }) };
  }
  // Old 1C services can return fuzzy hits and totals that include variants.
  // Matching, filtering and paging must therefore happen in the real pipeline.
  const rows = products.filter((p) => !body.ПослеКода || p.Код > body.ПослеКода);
  const items = rows.slice(0, body.Лимит);
  const more = rows.length > items.length;
  return { status: 200, text: JSON.stringify({
    success: true, items, total_count: products.length,
    has_more: more, next_cursor: more ? items.at(-1).Код : "",
  }) };
});
const codes = (items) => Array.from(items, (p) => p.code);
const withoutSlashes = (items) => assert(items.every((p) => !/[/\\]/.test(p.article)));
const search = (query, options = {}) => api.fetchCatalogProductsByQuery({
  searchQuery: query, searchFilter: "all", page: 1, limit: 2,
  forceAllgoodsSource: true, includePriceEnrichment: false, retries: 0, ...options,
});
async function collect(query, options = {}) {
  const items = [];
  let cursor = "";
  for (let page = 1; page <= 50; page++) {
    const result = await search(query, { ...options, page, cursor });
    items.push(...result.items);
    if (!result.hasMore) {
      assert.equal(new Set(codes(items)).size, items.length, "No duplicates between pages");
      return items;
    }
    cursor = result.nextCursor;
  }
  assert.fail("Search pagination did not terminate");
}

// The rule applies to every field, even an exact internal code or producer.
const variant = { code: "123456", article: "OP570/1", name: "Фільтр OP570", producer: "FILTRON", description: "Golf" };
for (const [field, query] of Object.entries({ code: "123456", article: "OP570", name: "фільтр", producer: "FILTRON", description: "Golf" })) {
  assert.equal(api.matchesSearchField(variant, query, field), false, field);
}
assert(api.matchesSearchField(variant, "OP570/1", "article"));
assert(api.matchesSearchField({ ...variant, article: "OP570\\1" }, "OP570\\1", "article"));
for (const query of ["OP570/10", "OP570/01", "OP57/01", "OP-570/1", "OP570//1", "OP570\\1", "OP570/1X", "OP570/"]) {
  assert(!api.matchesSearchField(variant, query, "article"), query);
}
assert(!api.isSearchArticleAllowed({}, "OP570/1"));
assert(!api.matchesSearchField(variant, "OP570", "article", "OP570/999"));
assert(!api.matchesCrossNumbers(["op5701"], "OP570/1"));
assert(api.matchesSearchField({ ...variant, article: "LV1-H8/H11/H16" }, "lv1-H8 / H11/H16", "article"));
assert(api.isSearchArticleAllowed(variant, "   "), "Browsing keeps all articles");
assert(api.isSearchArticleAllowed({ article: "09.9772-11" }, "09977211"), "Other separators stay searchable");
assert(api.isSearchArticleAllowed({}, "фільтр"), "Products without an article stay searchable");

assert.deepEqual(codes(await collect("OP570")), ["0100", "0102", "0103"]);
assert.equal((await search("OP570")).totalCount, 3, "Upstream totals must be recomputed after filtering");
assert.deepEqual(codes(await collect("OP570", { searchFilter: "article" })), ["0100", "0102"]);
assert.deepEqual(codes(await collect("щз570")), ["0100", "0102", "0103"]);
assert.equal((await search("щз570")).correctedQuery, "op570");
for (const [searchFilter, query] of Object.entries({ all: "фільтр", name: "фільтр", producer: "FILTRON", description: "Golf", code: "0000" })) {
  withoutSlashes(await collect(query, { searchFilter }));
}
assert.deepEqual(codes(await collect("OP570", { sortOrder: "asc" })), ["0102", "0103", "0100"]);
assert.deepEqual(codes(await collect("OP570", { sortOrder: "desc" })), ["0100", "0103", "0102"]);
const exactCodes = ["0000", "0200", "0201"];
const withAnalogs = [...exactCodes, "0101", "0103"];
assert.deepEqual(codes(await collect("OP570/1")), withAnalogs);
const beforeSpaced = calls.length;
assert.deepEqual(codes(await collect("oP 570 / 1", { searchFilter: "article" })), withAnalogs);
const lookups = calls.slice(beforeSpaced).map(c => c.body);
assert.deepEqual([...new Set(lookups.map(body => body.НомерПоКаталогу).filter(Boolean))].sort(), ["op 570 / 1", "op570/1"]);
assert(lookups.some(body => body.Наименование === "op570/1"));
assert.deepEqual(codes(await collect("OP570/1", { sortOrder: "asc" })), ["0200", "0000", "0103", "0101", "0201"]);
assert.deepEqual(codes(await collect("ap149/1")), ["0301", "0302", "0303"]);
assert.deepEqual(codes(await collect("ap149/2-2x")), ["0310", "0311"]);
withoutSlashes(await collect("ap149"));
// A narrower 1C response only returns the owner of the cross-reference.
// Request LX684 once and ignore its own list and fuzzy prefix hits.
const coldLookups = [];
const narrow = loadCatalogSearch(async (_, { body }) => {
  const key = body.НомерПоКаталогу;
  coldLookups.push(key ?? body.Наименование);
  const items = key === "lx684"
    ? [product("B", "LX684", "Елемент (OTHER123)"), product("C", "LX6841")]
    : body.Наименование === "ap149/5"
      ? [product("A", "103042", "Елемент (AP149/5/ LX684/ AP149/1)")]
      : [];
  return { status: 200, text: JSON.stringify({ success: true, items, has_more: false, total_count: items.length }) };
});
const narrowResult = await narrow.fetchCatalogProductsByQuery({
  searchQuery: "ap149/5", searchFilter: "article", forceAllgoodsSource: true, includePriceEnrichment: false,
});
assert.deepEqual(codes(narrowResult.items), ["A", "B"]);
assert.deepEqual(coldLookups.sort(), ["ap149/5", "ap149/5", "lx684"]);
assert.deepEqual(codes(await collect("OP570\\99")), ["0104"]);
for (const miss of ["OP570/999", "OP570/", "OP570/01", "OP570/1X", "OP570XYZ"]) {
  const result = await search(miss);
  assert.equal(result.items.length, 0, miss);
  assert.equal(result.totalCount, 0);
  assert(!result.hasMore && !result.correctedQuery);
}
await assert.rejects(search("OP570", { directOffset: 2 }), /DIRECT_PAGINATION_UNSUPPORTED/);

const legacy = await collect("фільтр", { selectedCars: ["Golf"], forceAllgoodsSource: false });
withoutSlashes(legacy);
assert.deepEqual(codes(await collect("ap149/1", { selectedCars: ["Golf"], forceAllgoodsSource: false })), ["0301", "0302", "0303"]);
assert.equal(legacy.length, 5, "Legacy filtering happens before page slicing");
assert.equal((await search("", { limit: 100 })).items.length, products.length, "Empty-query browsing remains complete");
const vehicle = { brand: "VOLKSWAGEN", model: "Golf IV", year: 2000 };
assert.equal((await search("", { vehicle, limit: 100 })).items.length, products.length, "Vehicle browsing without a text query keeps slash articles");
withoutSlashes((await search("Golf", { vehicle, limit: 100 })).items);
assert.deepEqual(codes(await collect("OP570/1", { vehicle })), withAnalogs);
assert.equal((await search("OP570/1", { vehicle: { ...vehicle, year: 2022 } })).items.length, 0);
assert.equal((await search("Двигун", { vehicle })).items.length, 0);
const leafCalls = [];
const leafApi = loadCatalogSearch(async (_, { body }) => {
  leafCalls.push(body);
  return { status: 200, text: JSON.stringify({ success: true, items: [], has_more: false, total_count: 0 }) };
});
const leaf = await leafApi.fetchCatalogProductsByQuery({
  group: "Фільтри", subcategory: "Паливні", forceAllgoodsSource: true, includePriceEnrichment: false,
});
assert.equal(leaf.items.length, 0);
assert(leafCalls.length && leafCalls.every(body => body.Подгруппа === "Паливні"), "Empty subcategories must not expand to the parent group");

// Warm search powers both the catalog and ranked quick suggestions.
const listing = (searchQuery, extra = {}) => api.listCatalogFromSnapshot({
  searchQuery, searchFilter: "all", group: "", subcategory: "", producer: "",
  selectedCategories: [], expandHierarchy: false, vehicle: null,
  sortOrder: "none", nameSort: "none", pricedOnly: false, withPhoto: false,
  inStock: false, priceFrom: null, priceTo: null, offset: 0, limit: 100, ...extra,
});
const firstPromo = await listing("OP570/999", { promoOnly: true });
assert.equal(firstPromo.totalCount, 0, "Promo searches keep the filters on the first request too");
// The optional cross-number register is loaded once by the first indexed
// article search. Warm that dependency before asserting request-free reuse.
await api.searchCatalogIndex("OP570", { filter: "all", limit: 2, rank: true });
const warmCalls = calls.length;
for (const rank of [false, true]) {
  let offset = 0;
  let afterCode = "";
  const found = [];
  for (let page = 0; page < 10; page++) {
    const result = await api.searchCatalogIndex("OP570", { filter: "all", limit: 2, rank, offset, afterCode });
    assert(result);
    assert.equal(result.totalCount, 4, "Only the eligible analog contributes to the count");
    withoutSlashes(result.items);
    found.push(...result.items);
    if (!result.hasMore) break;
    offset += result.items.length;
    afterCode = result.items.at(-1).code;
  }
  assert.equal(new Set(codes(found)).size, 4);
  assert.deepEqual(codes(found).sort(), ["0100", "0101", "0102", "0103"]);
  if (rank) assert.equal(found[0].article, "OP570", "Exact articles lead quick suggestions");
}
const facets = await api.searchCatalogIndex("фільтр", { filter: "all", limit: 16, rank: true });
withoutSlashes(facets.items);
assert.equal(facets.totalCount, 5, "No unrelated analogs for a text query");
assert.equal(facets.facets.categories[0].count, 5, "Facet counts exclude slash variants");
const spelling = await api.searchCatalogIndex("філтр", { filter: "name", limit: 16, rank: true });
assert(spelling.items.length > 0);
withoutSlashes(spelling.items);
for (const query of ["OP570/999", "OP570"]) {
  const miss = await api.searchCatalogIndex(query, {
    filter: "article", limit: 2, rank: true, articleQuery: "OP570/999",
  });
  assert.equal(miss.totalCount, 0);
  assert(!miss.correctedQuery && !miss.hasMore);
}
assert.equal(calls.length, warmCalls, "Warm suggestions and recoveries need no extra 1C requests");

for (const extra of [{}, { sortOrder: "asc" }, { producer: "FILTRON" }, { group: "Фільтри", subcategory: "Оливні" }]) {
  const result = await listing("OP570", extra);
  assert(result);
  withoutSlashes(result.items);
  assert.equal(result.totalCount, result.items.length);
}
assert.deepEqual(codes((await listing("OP570")).items), ["0100", "0102", "0103", "0101"]);
assert.deepEqual(codes((await listing("OP570/1")).items), withAnalogs);
assert.deepEqual(codes((await listing("ap149/1", { producer: "MAHLE" })).items), ["0301"]);
assert.deepEqual(codes((await listing("REG123/1")).items), ["0301", "0302"]);
assert.deepEqual(codes((await listing("ap149/2-2X")).items), ["0310", "0311"]);
assert.equal((await listing("ap149/2")).totalCount, 0);
assert.deepEqual(codes((await listing("OP570/1", { producer: "FILTRON" })).items), ["0000"]);
assert.equal((await listing("OP570/999", { sortOrder: "asc" })).totalCount, 0);
assert.equal((await listing("")).totalCount, products.length);

// Exercise the actual API's suggestion cursor and cold promo fallback too.
const route = {};
let coldPromo = false;
const modules = {
  "next/server": { NextResponse: Response },
  "app/lib/vehicle-fitment": { readVehicleSelection: () => null, matchesVehicleFitment: () => true },
  "app/lib/car-model-search": { isVehicleModelSearch: () => false },
  "app/lib/public-catalog-product": { withoutCostPrice: (item) => item },
  "app/lib/catalog-image-batch-server": { warmCatalogImages: () => {} },
  "app/lib/catalog-server": {
    ...api,
    listCatalogFromSnapshot: (query) => coldPromo ? Promise.resolve(null) : api.listCatalogFromSnapshot(query),
    fetchPromoCatalogProducts: async () => ({ products: [variant, { ...variant, code: "PROMO", article: "LX684", name: "Фільтр OP570 (AP149/1)" }], stale: false }),
  },
  "app/lib/catalog-search": api,
  "app/lib/catalog-links": { buildCatalogCategoryPath: () => "/category", buildManufacturerPathFromLabel: () => "/brand" },
  "app/lib/catalog-params-server": {},
  "app/lib/product-params": { decodeProductParamFilters: () => [] },
  "app/lib/catalog-page-route-cache": { routeSuccessCache: new Map() },
  "app/lib/search-miss-log": { recordSearchMiss() {} },
};
vm.runInNewContext(ts.transpileModule(readFileSync("app/api/catalog-page/route.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: route, console, setTimeout, clearTimeout,
  require: (name) => {
    assert(name in modules, `Unexpected API dependency: ${name}`);
    return modules[name];
  },
});
const post = async (body) => {
  const response = await route.POST(new Request("http://localhost/api/catalog-page", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  assert.equal(response.status, 200);
  return response.json();
};
withoutSlashes((await post({ searchQuery: "OP570", purpose: "suggestions", limit: 16 })).items);
assert.deepEqual(codes((await post({ searchQuery: "REG123/1", purpose: "suggestions" })).items), ["0301", "0302"]);
for (const purpose of ["suggestions", "catalog"]) {
  for (const searchFilter of ["all", "article"]) {
    const body = { purpose, searchFilter, limit: 16 };
    const result = await post({ ...body, searchQuery: "ap149/1" });
    assert.deepEqual(codes(result.items), ["0301", "0302", "0303"], "No chains, compact collisions or plain mentions");
    assert.equal(result.totalCount, 3);
    assert.deepEqual(codes((await post({ ...body, searchQuery: "AP 149 / 10" })).items), ["0305", "0306"]);
    assert.equal((await post({ ...body, searchQuery: "AP149/01" })).totalCount, 0);
    withoutSlashes((await post({ ...body, searchQuery: "AP149" })).items);
  }
}
const rankedBody = { searchQuery: "OP570/1", searchFilter: "article", purpose: "suggestions", limit: 2 };
const firstRanked = await post(rankedBody);
assert.equal(firstRanked.totalCount, withAnalogs.length);
assert(!firstRanked.correctedQuery && firstRanked.nextCursor);
const nextRanked = await post({ ...rankedBody, cursor: firstRanked.nextCursor });
assert.equal(nextRanked.totalCount, firstRanked.totalCount);
const lastRanked = await post({ ...rankedBody, cursor: nextRanked.nextCursor });
const ranked = codes([...firstRanked.items, ...nextRanked.items, ...lastRanked.items]);
assert.deepEqual(ranked.slice(0, 3).sort(), exactCodes);
assert.deepEqual(ranked.slice(3), ["0101", "0103"]);
assert(!lastRanked.hasMore);
const miss = await post({ ...rankedBody, searchQuery: "OP570/999" });
assert.equal(miss.totalCount, 0);
assert(!miss.nextCursor && !miss.correctedQuery);
assert.equal((await post({ searchQuery: "OP570/999", sortOrder: "asc" })).totalCount, 0);
const countRoute = {};
vm.runInNewContext(ts.transpileModule(readFileSync("app/api/catalog-search-count/route.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: countRoute, URL, URLSearchParams,
  require: name => modules[name],
});
const countCalls = calls.length;
for (const [query, producer, expected] of [["ap149/1", "", 3], ["OP570/1", "", 5], ["OP 570 / 1", "FILTRON", 1], ["OP570/999", "", 0]]) {
  const params = new URLSearchParams({ search: query, producer });
  const response = await countRoute.GET(new Request(`http://localhost/api/catalog-search-count?${params}`));
  assert.deepEqual(await response.json(), { totalCount: expected, exact: true });
}
assert.equal(calls.length, countCalls, "Counting exact articles reuses the listing snapshot");
coldPromo = true;
assert.deepEqual(codes((await post({ promoOnly: true, searchQuery: "ap149/1" })).items), ["PROMO"]);
assert.deepEqual(codes((await post({ promoOnly: true, searchQuery: "OP570/1" })).items), ["123456"]);
assert.equal((await post({ promoOnly: true, searchQuery: "OP570/999" })).totalCount, 0);
assert.equal((await post({ promoOnly: true, searchQuery: "Двигун" })).totalCount, 0);
const promo = await post({ promoOnly: true, searchQuery: "OP570", limit: 100 });
withoutSlashes(promo.items);
assert.equal(promo.totalCount, 1);
assert.equal((await post({ promoOnly: true, searchQuery: "", limit: 100 })).totalCount, 2);

console.log("Search slash rules passed: all fields, fuzzy batches, totals, cursor pages, sorts, layout/spelling, analogs, facets, ranked suggestions, legacy source and empty-query browsing.");
