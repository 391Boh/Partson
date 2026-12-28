// node scripts/test-catalog-search.mjs
import assert from "node:assert/strict";
import { loadCatalogSearch } from "./lib/catalog-search-harness.mjs";

const product = (code, name, article, producer = "BRAND", price = 10) => ({
  Код: code, Наименование: name, НомерПоКаталогу: article,
  ПроизводительНаименование: producer, ЦінаПрод: price, Кількість: 2,
});
let products = [
  product("001", "Фільтр OC90", "OC90", "KNECHT", 20),
  product("002", "Фільтр аналог (OC90)", "AB2", "BOSCH", 10),
  product("003", "Масляний фільтр", "OC90OF", "KNECHT", 30),
  product("004", "Інший товар", "XX", "OC90", 0),
  product("005", "Фільтр Golf 4", "G4", "BOSCH", 15),
];
let calls = [];
let fail = false;
let malformed = false;
const fields = ["Наименование", "НомерПоКаталогу", "Код", "ПроизводительНаименование", "Описание"];
const transport = async (_endpoint, options) => {
  calls.push(options.body);
  if (fail) return { status: 503, text: "unavailable" };
  if (malformed) return { status: 200, text: "not JSON" };
  const body = options.body;
  const field = fields.find((key) => body[key]);
  const query = (body[field] || "").toLowerCase();
  let items = products.filter((p) => {
    // Reproduce the service's noisy name matches for OEM identifiers.
    if (field === "Наименование" && query === "oc90") return true;
    return !field || (p[field] || "").toLowerCase().includes(query);
  });
  const direction = body.СортировкаПоЦене;
  const price = (p) => p.ЦінаПрод > 0 ? p.ЦінаПрод : direction === "ASC" ? 999999999999 : -1;
  items.sort((a, b) => (direction ? (price(a) - price(b)) * (direction === "ASC" ? 1 : -1) : 0) || a.Код.localeCompare(b.Код));
  const total = items.length;
  const cursor = body.ПослеКода;
  // Like the real 1C: price-sorted results ignore the cursor and never return
  // a next_cursor, so a sorted listing can't be paged at the source.
  if (cursor && !direction) items = items.filter((p) => p.Код > cursor);
  const hasMore = items.length > body.Лимит;
  items = items.slice(0, body.Лимит);
  const last = items.at(-1);
  return { status: 200, text: JSON.stringify({
    success: true, items, total_count: cursor ? -1 : total, has_more: hasMore,
    next_cursor: hasMore && last && !direction ? last.Код : "",
  }) };
};
const api = loadCatalogSearch(transport);
async function search(query, extra = {}) {
  return api.fetchCatalogProductsByQuery({
    searchQuery: query, searchFilter: "all", page: 1, limit: 2,
    forceAllgoodsSource: true, includePriceEnrichment: false, retries: 0, ...extra,
  });
}
async function collect(query, extra = {}) {
  const codes = [];
  let cursor = "";
  for (let page = 1; page < 20; page++) {
    const result = await search(query, { ...extra, page, cursor });
    codes.push(...result.items.map((p) => p.code));
    if (!result.hasMore) return codes;
    assert.ok(result.nextCursor && result.nextCursor !== cursor);
    cursor = result.nextCursor;
  }
  assert.fail("Pagination did not terminate");
}

// OC90OF is another article: a query with letters names one whole code.
assert.deepEqual(await collect("OC90"), ["001", "002", "004"]);
assert.deepEqual(await collect("OC90", { searchFilter: "article" }), ["001"]);
assert.deepEqual(await collect("OC90", { searchFilter: "name" }), ["001", "002"]);
assert.deepEqual(await collect("BOSCH"), ["002", "005"]);
assert.deepEqual(await collect("Golf 4"), ["005"]);
assert.deepEqual(await collect("OC90", { sortOrder: "asc" }), ["002", "001", "004"]);
assert.deepEqual(await collect("OC90", { sortOrder: "desc" }), ["001", "002", "004"]);
assert.deepEqual(await collect("щс90"), ["001", "002", "004"]);
assert.equal((await search("щс90")).correctedQuery, "oc90");
assert.deepEqual(await collect("фшдвддunlikely"), []);
assert.deepEqual(await collect("filtr"), ["001", "002", "003", "005"]);
calls = [];
await search("OC90");
assert.ok(calls.every((body) => fields.some((field) => body[field] === "oc90")), "Literal hits must not trigger alternatives");
assert.deepEqual(Array.from((await search("OC90", { page: 4 })).items), []);
fail = true;
await assert.rejects(search("OC90"), /503/);
fail = false;
malformed = true;
await assert.rejects(search("OC90"), /invalid response/);
malformed = false;

// Real matches occur AFTER a full fuzzy batch. They must not be dropped.
products = Array.from({ length: 125 }, (_, i) => product(String(i).padStart(4, "0"), "Зайвий товар", "NO"));
products.push(product("0200", "Фільтр OC90", "REAL"), product("0201", "Фільтр OC90", "REAL2"));
assert.deepEqual(await collect("OC90"), ["0200", "0201"]);
assert.equal((await search("OC90")).totalCount, 2);
// Sorted search across many source pages: 1C can't page sorted results, so
// the search must page unsorted matches and sort them itself — globally, with
// unpriced items last and no "non-advancing cursor" failure.
products = Array.from({ length: 700 }, (_, i) => product(
  String(i).padStart(4, "0"), "Фільтр OC90", "S" + i, "BRAND", i % 7 === 0 ? 0 : 1000 - i
));
calls = [];
const sortedFirst = await search("фільтр", { sortOrder: "asc", limit: 5 });
assert.ok(calls.every((body) => !("СортировкаПоЦене" in body)), "Search fetches must not ask 1C to sort");
assert.deepEqual(Array.from(sortedFirst.items, (item) => item.priceEuro), [301, 302, 303, 304, 305]);
const sortedDesc = await collect("фільтр", { sortOrder: "desc", limit: 50 });
assert.equal(sortedDesc.length, 700);
assert.equal(sortedDesc[0], "0001");
const unpricedTail = products.filter((p) => p.ЦінаПрод === 0).map((p) => p.Код);
assert.deepEqual(sortedDesc.slice(-unpricedTail.length), unpricedTail);
products = [
  product("001", "Фільтр OC90", "OC90", "KNECHT", 20),
  product("002", "Фільтр аналог (OC90)", "AB2", "BOSCH", 10),
  product("003", "Масляний фільтр", "OC90OF", "KNECHT", 30),
  product("004", "Інший товар", "XX", "OC90", 0),
  product("005", "Фільтр Golf 4", "G4", "BOSCH", 15),
];

// Description-only hits participate in the union and retain every page.
products = Array.from({length:45}, (_,i)=>({
  ...product(String(i).padStart(4,"0"), i===0?"Сумісність Golf":"Запчастина", i===1?"Golf-REF":"PART-"+i),
  Описание: i<2?"":`Сумісність Golf 4, двигун 1.9 TDI`,
}));
assert.deepEqual(await collect("Golf", {limit:16}), products.map(p=>p.Код));
assert.deepEqual(await collect("Golf", {searchFilter:"description",limit:16}), products.slice(2).map(p=>p.Код));
assert.deepEqual(await collect("Golf", {searchFilter:"article"}), ["0001"]);
assert.deepEqual(await collect("Golf", {searchFilter:"name"}), ["0000"]);
assert.ok(calls.filter(body=>body.Описание).every(body=>body.ВключатьОписание===true));
// Unsupported description filters may return fuzzy batches: verify locally
// and continue until a genuine match, without the old 400-item scan cutoff.
const fuzzyDescriptions=loadCatalogSearch(async (_endpoint,{body})=>{
  const rows=Array.from({length:520},(_,i)=>({...product(String(i).padStart(4,"0"),"Інший товар","X"),Описание:i===519?"Сумісність Golf":"Інше"}));
  const matches=rows.filter(p=>!body.ПослеКода||p.Код>body.ПослеКода);
  const page=matches.slice(0,body.Лимит);
  return {status:200,text:JSON.stringify({items:page,has_more:matches.length>page.length,next_cursor:matches.length>page.length?page.at(-1).Код:""})};
});
assert.deepEqual(Array.from((await fuzzyDescriptions.fetchCatalogProductsByQuery({searchQuery:"Golf",searchFilter:"description",limit:16,forceAllgoodsSource:true,includePriceEnrichment:false})).items,p=>p.code),["0519"]);
// A warmed index must include descriptions and agree with the live union.
await api.fetchPromoCatalogProducts();
const indexed=await api.searchCatalogIndex("Golf",{filter:"all",limit:100});
assert.deepEqual(Array.from(indexed.items,p=>p.code),products.map(p=>p.Код));
assert.equal(indexed.totalCount,45);
const partial=loadCatalogSearch(async (_endpoint,{body})=>body.ПослеКода?{status:503,text:"unavailable"}:{status:200,text:JSON.stringify({items:[products[0]],has_more:true,next_cursor:products[0].Код})});
await assert.rejects(partial.fetchPromoCatalogProducts(),/snapshot request failed/);
assert.equal(await partial.searchCatalogIndex("Golf",{filter:"all",limit:16}),null);

console.log("Catalog search regression checks passed: fields, duplicates, pagination, sorting, layout, transliteration, failures and fuzzy matches.");

const helpers = loadCatalogSearch(transport);
assert.equal(helpers.suggestionDisplayName("Фільтр (примітка (вкладена)) оливи (OEM)"), "Фільтр оливи");
assert.equal(helpers.suggestionDisplayName("Фільтр (незакрита примітка"), "Фільтр");
assert.equal(helpers.suggestionDisplayName("Фільтр （OEM）"), "Фільтр");
await assert.rejects(helpers.searchProductFields({
  query: "OC90", fields: ["name"], limit: 8, cursor: "", sort: "none",
  fetchPage: async () => ({ items: [], hasMore: true, nextCursor: "001" }),
}), /non-advancing cursor/);

// Suggestions and catalog reuse identical upstream batches despite visible limits.
products = Array.from({ length: 40 }, (_, i) => product(String(i).padStart(4, "0"), "Фільтр OC90", "OC90-" + i));
calls = [];
const suggestionPage = await search("OC90", { limit: 8 });
const suggestionRequests = calls.map(body => JSON.stringify(body)).sort();
calls = [];
const catalogPage = await search("OC90", { limit: 16 });
assert.deepEqual(calls.map(body => JSON.stringify(body)).sort(), suggestionRequests);
assert.equal(suggestionPage.items.length, 8);
assert.equal(catalogPage.items.length, 16);
console.log("Search batch reuse passed for suggestions and catalog.");

// The reported FE30970/30970 case: article-only, name-only and description-only
// hits work through live paging, the warm index and ranked quick suggestions.
products = [
  product("001", "Деталь FEBI", "FE30970"),
  product("002", "Деталь (FE30970)", "ALT-REF"),
  { ...product("003", "Деталь", "OTHER-REF"), Описание: "Аналог FE30970" },
  product("004", "Інша деталь FE130970", "FE130970"),
  product("005", "Деталь FE30970/1", "FE30970/1"),
  product("006", "Деталь", "30970"),
  product("007", "Деталь", "FE309701"),
];
const numericCodes = ["001", "002", "003", "006", "007"];
// FE309701 is another article: the full number with letters matches whole.
assert.deepEqual(await collect("fe30970"), ["001", "002", "003"]);
assert.deepEqual(await collect("30970"), numericCodes);
assert.deepEqual(await collect("3097"), numericCodes);
assert.deepEqual(await collect("30970", { searchFilter: "article" }), ["001", "006", "007"]);
assert.deepEqual(await collect("30970", { searchFilter: "name" }), ["002"]);
assert.deepEqual(await collect("30970", { searchFilter: "description" }), ["003"]);
assert.deepEqual(await collect("30970", { sortOrder: "asc" }), numericCodes);
assert.equal((await search("30970")).totalCount, numericCodes.length);
const numericIndex = loadCatalogSearch(transport);
await numericIndex.fetchPromoCatalogProducts();
for (const rank of [false, true]) {
  const first = await numericIndex.searchCatalogIndex("30970", { filter: "all", limit: 2, rank });
  assert.equal(first.totalCount, numericCodes.length);
  assert.equal(first.hasMore, true);
  const next = await numericIndex.searchCatalogIndex("30970", {
    filter: "all", limit: 10, rank, offset: 2, afterCode: rank ? undefined : first.items.at(-1).code,
  });
  const found = Array.from([...first.items, ...next.items], (product) => product.code);
  assert.deepEqual([...found].sort(), numericCodes);
  if (rank) assert.deepEqual(found.slice(0, 2), ["006", "001"], "Exact numeric articles lead suggestions");
}
console.log("Numeric article regression passed: 30970 finds FE30970 in articles/names/descriptions, with paging, ranking and slash exclusion.");
