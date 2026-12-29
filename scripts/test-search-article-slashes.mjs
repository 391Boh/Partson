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

// OP570 is neither OP570OF nor a list naming only OP570/1 (0103).
assert.deepEqual(codes(await collect("OP570")), ["0100"]);
assert.equal((await search("OP570")).totalCount, 1, "Upstream totals must be recomputed after filtering");
assert.deepEqual(codes(await collect("OP570", { searchFilter: "article" })), ["0100"]);
assert.deepEqual(codes(await collect("щз570")), ["0100"]);
assert.equal((await search("щз570")).correctedQuery, "op570");
for (const [searchFilter, query] of Object.entries({ all: "фільтр", name: "фільтр", producer: "FILTRON", description: "Golf", code: "0000" })) {
  withoutSlashes(await collect(query, { searchFilter }));
}
assert.deepEqual(codes(await collect("OP570", { sortOrder: "asc" })), ["0100"]);
assert.deepEqual(codes(await collect("OP570", { sortOrder: "desc" })), ["0100"]);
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
    assert.equal(result.totalCount, 2, "Only the eligible analog contributes to the count");
    withoutSlashes(result.items);
    found.push(...result.items);
    if (!result.hasMore) break;
    offset += result.items.length;
    afterCode = result.items.at(-1).code;
  }
  assert.equal(new Set(codes(found)).size, 2);
  assert.deepEqual(codes(found).sort(), ["0100", "0101"]);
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
assert.deepEqual(codes((await listing("OP570")).items), ["0100", "0101"]);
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


// ── Production regression, 28.12: the 18 products partson.shop returned for
// "AP149" (names verbatim). None has the article AP149 or AP1491; they only
// list fractional FILTRON numbers. Every result must be explained by the
// exact number typed — never by a part of AP149/1 or a compaction to AP1491.
const real = [
  ["00-00001770", "B2W030PR", "JC PREMIUM", "Фільтр JC PREMIUM B2W030PR (AP149/3)"],
  ["00-00001878", "B2S006PR", "JC PREMIUM", "Фільтр JC PREMIUM B2S006PR (LX1080/ AP149/4)"],
  ["00-00001883", "AF1612", "ALPHA", "Фільтр повітряний OCTAVIA GOLF IV (AP149/1/LX1835/AF1612/LX684/RF1554FSWB/1J0129620/8L0133837B)"],
  ["00-00001947", "LX684", "MAHLE", "Фільтр MAHLE LX684 (AP149/1)"],
  ["00-00003137", "LX684.", "KNECHT", "Фільтр KNECHT LX684 (AP149/1)"],
  ["00-00003565", "B2W031PR", "JC PREMIUM", "Фільтр JC PREMIUM B2W031PR (AP149/2-2X)"],
  ["00-00004083", "WH100", "WUNDER", "Фільтр WUNDER WH100 (AP149/1)"],
  ["00-00005082", "WA6773", "WIX", "Фільтр повітряний TOURAN 02- (AP149/6/B2W033PR/LX1455/A1152/WA6773/ADV182266)"],
  ["00-00005186", "B2W033PR", "JC PREMIUM", "Фільтр повітряний TOURAN 02- (AP149/6/B2W033PR/LX1455/A1152/WA6773/ADV182266)"],
  ["00-00005285", "LX2093", "KNECHT", "Фільтр KNECHT LX2093 (AP149/10)"],
  ["00-00005303", "AF1635", "ALPHA", "Фільтр повітряний FABIA GOLF 99-(AP149/3/LX977D/036129620D/A1131/WA6688/AF1635)"],
  ["00-00005887", "AF1818", "ALPHA", "Фільтр ALPHA  AF1818 (LX2093/ AP149/10)"],
  ["00-00005945", "103056", "SOLGY", "Фільтр SOLGY 103056 (AP149/3/ LX977D)"],
  ["00-00006321", "AF1613", "ALPHA", "Фільтр повітряний POLO FABIA 01-(LX1080/ AP149/4/AF1613/A1135/03E129620/WA6762/C3093/1/VAL585113)"],
  ["00-00006695", "103042", "SOLGY", "Фільтр SOLGY 103042 (AP149/5/ LX684/ AP149/1)"],
  ["00-00007609", "AF1846", "ALPHA", "Фільтр ALPHA  AF1846 (LX925/S/ AP149/2-2X)"],
  ["РТ-00000925", "RF1554FSWB", "GOODREM", "Фільтр повітряний OCTAVIA GOLF IV (AP149/1/LX1835/AF1612/LX684/RF1554FSWB/1J0129620/8L0133837B)"],
  ["РТ-00001046", "AF1830", "ALPHA", "Фільтр повітряний GOLF TOURAN 03- (AF1830/ AP149/7 /WA9473/LX1643/A1216/03C129620 )"],
  // Synthetic controls: a real AP1491 and an unrelated filter.
  ["ZZ-AP1491", "AP1491", "TEST", "Фільтр TEST AP1491 (ZX9001)"],
  ["ZZ-ZX9001", "ZX9001", "TEST", "Фільтр TEST ZX9001"],
  ["ZZ-OTHER", "OC90", "KNECHT", "Фільтр KNECHT OC90 (WL7129)"],
].map(([code, article, producer, name]) => ({ ...product(code, article, name, producer), Описание: `Аналоги: ${name.match(/\((.*)\)/)?.[1] ?? ""}` }));
const realGroups = [
  { n: ["AP149/1", "LX684", "WH100", "AF1612"], c: ["00-00001947"] },
  { n: ["AP149/10", "LX2093", "AF1818"], c: ["00-00005285"] },
  { n: ["AP149/3", "LX977D", "103056"], c: ["00-00005945"] },
  // 1C splits "(AP149/2-2X)" into AP149 and 2-2X (no pair-suffix rule).
  { n: ["B2W031PR", "AP149", "2-2X"], c: ["00-00003565"] },
  { n: ["AF1846", "LX925/S", "AP149", "2-2X"], c: ["00-00007609"] },
];
const realApi = loadCatalogSearch(async (_, { body }) => {
  if (body.Дія === "НомериДляПошуку") return { status: 200, text: JSON.stringify({ success: true, groups: realGroups }) };
  // 1C's own lookup is fuzzy: it returns every row and the pipeline must decide.
  const rows = real.filter((p) => !body.ПослеКода || p.Код > body.ПослеКода);
  const items = rows.slice(0, body.Лимит);
  const more = rows.length > items.length;
  return { status: 200, text: JSON.stringify({ success: true, items, total_count: real.length, has_more: more, next_cursor: more ? items.at(-1).Код : "" }) };
});
// Independent oracle: the number through which an item may answer `query`.
const key = (value) => value.toUpperCase().replace(/[\s.]+/g, "");
const listed = (name) => (name.match(/\(([^)]*)\)/)?.[1] ?? "").split(/\s*\/\s*(?=[A-Z0-9]{4,}|[A-Z]+\d)/i).map(key);
const reasons = (query) => {
  const q = key(query);
  const byCode = new Map(real.map((p) => [p.Код, p]));
  const exact = real.filter((p) => key(p.НомерПоКаталогу) === q || listed(p.Наименование).includes(q));
  const why = new Map(exact.map((p) => [p.Код, key(p.НомерПоКаталогу) === q ? `article ${q}` : `lists ${q}`]));
  for (const source of exact) {
    for (const other of byCode.values()) {
      if (why.has(other.Код)) continue;
      const linked = listed(source.Наименование).includes(key(other.НомерПоКаталогу)) ||
        listed(other.Наименование).includes(key(source.НомерПоКаталогу)) ||
        realGroups.some((g) => g.n.map(key).includes(q) && (g.c.includes(other.Код) || g.n.map(key).includes(key(other.НомерПоКаталогу))));
      if (linked) why.set(other.Код, `analog of ${source.НомерПоКаталогу}`);
    }
  }
  return why;
};
const expectations = {
  "AP149": [], "ap 149": [], "AP1491": ["ZZ-AP1491", "ZZ-ZX9001"], "AP14/91": [], "AP149/01": [], "AP149/2": [],
  "AP149/1": ["00-00001883", "00-00001947", "00-00003137", "00-00004083", "00-00006695", "РТ-00000925"],
  " ap149/1 ": ["00-00001883", "00-00001947", "00-00003137", "00-00004083", "00-00006695", "РТ-00000925"],
  "AP149/10": ["00-00005285", "00-00005887"],
  "AP149/2-2X": ["00-00003565", "00-00007609"],
  // WH100 shares the register group of LX684.
  "LX684": ["00-00001883", "00-00001947", "00-00003137", "00-00004083", "00-00006695", "РТ-00000925"],
};
const realListing = (searchQuery, extra = {}) => realApi.listCatalogFromSnapshot({
  searchQuery, searchFilter: "all", group: "", subcategory: "", producer: "",
  selectedCategories: [], expandHierarchy: false, vehicle: null, sortOrder: "none", nameSort: "none",
  pricedOnly: false, withPhoto: false, inStock: false, priceFrom: null, priceTo: null, offset: 0, limit: 100, ...extra,
});
const realLive = async (searchQuery, searchFilter = "all") => {
  const found = [];
  let cursor = "";
  for (let page = 1; page < 30; page++) {
    const result = await realApi.fetchCatalogProductsByQuery({ searchQuery, searchFilter, page, limit: 5, cursor,
      forceAllgoodsSource: true, includePriceEnrichment: false, retries: 0 });
    found.push(...result.items);
    if (!result.hasMore) return found;
    cursor = result.nextCursor;
  }
  assert.fail("live search did not terminate");
};
await realApi.searchCatalogIndex("warm", { filter: "all", limit: 1 });
for (const [query, expected] of Object.entries(expectations)) {
  const sources = {
    index: (await realApi.searchCatalogIndex(query, { filter: "all", limit: 100 }))?.items,
    suggestions: (await realApi.searchCatalogIndex(query, { filter: "all", limit: 100, rank: true }))?.items,
    articleFilter: (await realApi.searchCatalogIndex(query, { filter: "article", limit: 100 }))?.items,
    listing: (await realListing(query))?.items,
    live: await realLive(query),
  };
  const why = reasons(query);
  for (const [source, items] of Object.entries(sources)) {
    // A miss in the warm index falls through to the live path (null).
    if (items == null) continue;
    const got = codes(items);
    for (const code of got) assert(why.has(code), `${source} "${query}" returned ${code} through no exact number`);
    if (source === "live" && expected.length > 0 && !hasSlash(query)) {
      // The live path has no analog index: exact matches only.
      assert.deepEqual(got.filter((c) => why.get(c)?.startsWith("analog")), [], `${source} ${query}`);
      continue;
    }
    if (source === "live" && hasSlash(query)) { assert(got.every((c) => expected.includes(c)), `${source} ${query}`); continue; }
    if (source === "listing") {
      // The listing reads name lists only, not the 1C register.
      assert(got.every((c) => expected.includes(c)), `${source} ${query}`);
      assert(expected.filter((c) => !why.get(c)?.startsWith("analog")).every((c) => got.includes(c)), `${source} ${query}`);
      continue;
    }
    assert.deepEqual([...got].sort(), [...expected].sort(), `${source} "${query}"`);
  }
}
function hasSlash(query) { return /[/\\]/.test(query); }
assert.equal((await realApi.searchCatalogIndex("AP149", { filter: "all", limit: 10 }))?.totalCount, 0, "A fresh snapshot answers the miss itself");
assert.deepEqual(codes(await realLive("AP149")), []);
assert.deepEqual(codes(await realLive("AP149", "name")), []);
assert.deepEqual(codes(await realLive("AP149", "description")), []);
assert.deepEqual(codes(await realLive("AP1491", "name")), ["ZZ-AP1491"]);
// The cross-number register must not answer a non-slash query through a fractional number.
assert(!realApi.matchesCrossNumbers(["ap149/1", "lx684"], "AP149"));
assert(!realApi.matchesCrossNumbers(["ap149/1", "lx684"], "AP1491"));
assert(realApi.matchesCrossNumbers(["ap149/1", "lx684"], "lx 684"));
// The tokenizer: a slash is an article suffix or a list separator.
assert.deepEqual([...realApi.codeWords("(AP149/1/WH100)")], ["ap149/1", "", "wh100", ""]);
assert.deepEqual([...realApi.codeWords("(AP149/5/ LX684/ AP149/1)")], ["ap149/5", "", "lx684", "", "ap149/1", ""]);
assert.deepEqual([...realApi.codeWords("(LX925/S/ AP149/2-2X)")], ["lx925/s", "", "ap149/22x", ""]);
assert.deepEqual([...realApi.codeWords("Фільтр IMP 220735 (C3093/1/VAL585113)")], ["imp", "220735", "", "c3093/1", "", "val585113", ""]);
assert(realApi.listsCode(realApi.codeWords("Фільтр IMP 220735"), "imp220735"));
assert(!realApi.listsCode(realApi.codeWords("(AP 149 / 1)"), "ap149"));
assert(!realApi.listsCode(realApi.codeWords("(AP 149 / 1)"), "ap1491"));
assert(realApi.listsCode(realApi.codeWords("(AP 149 / 1)"), "ap149/1"));
assert(!realApi.listsCode(realApi.codeWords("(AP149/10)"), "ap149/1"));
assert(!realApi.listsCode(realApi.codeWords("(AP149/1)"), "ap149/01"));
console.log("Production AP149 regression passed: AP149, AP1491, AP149/1, /10, /01, /2, /2-2X across index, suggestions, listing and live 1C path.");

console.log("Search slash rules passed: all fields, fuzzy batches, totals, cursor pages, sorts, layout/spelling, analogs, facets, ranked suggestions, legacy source and empty-query browsing.");
