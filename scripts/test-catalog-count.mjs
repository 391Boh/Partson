import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const compile = file => ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
let calls = 0;
const exports = {};
vm.runInNewContext(compile('app/lib/catalog-count-client.ts'), { exports, URLSearchParams, AbortSignal,
  fetch: async () => { calls++; return { ok: true, json: async () => ({ totalCount: 42, exact: true }) }; },
});
const a = exports.fetchCatalogCount('search=abc&filter=all');
const b = exports.fetchCatalogCount('filter=all&search=abc');
assert.equal(a, b);
assert.equal((await a).totalCount, 42);
await exports.fetchCatalogCount('search=abc&filter=all');
assert.equal(calls, 1, 'Heading and pagination must share one request');
const route = {};
let sent;
let snapshot = null; // no warm snapshot: the counter asks 1C
let liveCalls = 0;
vm.runInNewContext(compile('app/api/catalog-search-count/route.ts'), {
  exports: route, URL, URLSearchParams,
  require: name => name === 'next/server' ? { NextResponse: Response } : {
    fetchCatalogProductsByQuery: async options => { liveCalls++; sent = options; return { items: [], hasMore: false, totalCount: 0 }; },
    listCatalogFromSnapshot: async query => (snapshot ? { items: [], totalCount: snapshot.listing(query), hasMore: false, nextOffset: 0 } : null),
    searchCatalogIndex: async (query, options) => (snapshot ? { items: [], totalCount: snapshot.search(query, options) } : null),
    isFullCatalogSnapshotFresh: () => Boolean(snapshot),
    hasArticleSlash: value => /[/\\]/.test(value),
    // app/lib/vehicle-fitment (the route reads ?vehicle= since 25.10).
    readVehicleSelection: () => null,
  },
});
const response = await route.GET(new Request('http://localhost/api/catalog-search-count?priceTo=0'));
assert.equal(response.status, 200);
assert.equal(sent.priceTo, 0, 'A zero upper price bound is a real filter');
assert.equal(sent.priceFrom, null);
assert.equal((await response.json()).exact, true);

// A warm snapshot answers the counter from memory, by the listing's own source.
liveCalls = 0;
snapshot = {
  search: (query, options) => (query === 'oc90' && options.filter === 'all' && options.articleQuery === 'oc90' ? 12 : 0),
  listing: (query) => (query.group === 'Фільтри' && query.inStock ? 7 : query.searchQuery === 'zzz' ? 0 : 3),
};
const count = async (query) => (await (await route.GET(new Request(`http://localhost/api/catalog-search-count?${query}`))).json()).totalCount;
assert.equal(await count('search=oc90&filter=all'), 12, 'A plain search is counted by the search index');
assert.equal(await count('group=%D0%A4%D1%96%D0%BB%D1%8C%D1%82%D1%80%D0%B8&inStock=1'), 7, 'Filters are counted by the snapshot listing');
assert.equal(liveCalls, 0, 'Neither asks 1C');
await count('search=zzz&inStock=1');
assert.equal(liveCalls, 1, 'A filtered search miss is checked with 1C, as the listing does');
console.log('Catalog counts passed: request sharing, cache reuse, zero price bound, in-memory counts.');
