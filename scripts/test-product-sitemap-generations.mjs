// Regression (28.12.2026): every /product/sitemap/N.xml is ISR-cached on its
// own and may be rendered by another PM2 process or an hour later, so the
// children can be cut from different catalog snapshot generations. With
// positional chunks one insert shifted a boundary: a URL closed 5.xml and
// opened 6.xml, another product fell out. This renders each child from an
// arbitrary generation and checks the union has no duplicates and no gaps.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { isIndexableProduct } from "../app/lib/product-indexing.ts";
import { buildProductPath } from "../app/lib/product-url.ts";

const source = ts.transpileModule(readFileSync("app/lib/product-sitemap.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

// One module instance = one server process with its own memory cache, reading
// the shared .cache snapshot file (here: whatever `disk.entries` holds now).
const startProcess = (disk, env = {}) => {
  const clock = { now: 1_000_000 };
  const api = {};
  vm.runInNewContext(source, {
    exports: api, console, setTimeout, clearTimeout, Date: { now: () => clock.now },
    process: { env: { ...env } },
    require: (name) => {
      if (name === "node:fs/promises") {
        return { readFile: async () => JSON.stringify({ entries: disk.entries }) };
      }
      if (name === "app/lib/catalog-server") return { fetchCatalogProductsByQuery: async () => { throw new Error("no 1C in tests"); } };
      if (name === "app/lib/product-indexing") return { isIndexableProduct };
      if (name === "app/lib/product-url") return { buildProductPath };
      if (name === "app/lib/public-catalog-product") return { isPublicCatalogProduct: (item) => item.hasPhoto === true && item.priceEuro > 0 };
      throw new Error(name);
    },
  });
  // Past the 5-minute snapshot re-read window: the next call reloads the file.
  api.reload = () => { clock.now += 300_001; };
  return api;
};

const product = (index, overrides = {}) => ({
  code: `00-${String(index).padStart(8, "0")}`,
  article: `ART-${index}`,
  name: `Фільтр оливи ${index}`,
  producer: "TEST",
  priceEuro: 10 + (index % 7),
  quantity: 1,
  hasPhoto: true,
  ...overrides,
});

const urlsOf = (entries) => entries.map(buildProductPath);
// Results come from another vm realm: compare plain JSON, not prototypes.
const plain = (value) => JSON.parse(JSON.stringify(value));
const canonicalSet = (entries) => new Set(urlsOf(entries.filter(isIndexableProduct)));

// Generation 1: 6000 products, with two records sharing one canonical URL.
const gen1 = Array.from({ length: 6000 }, (_, index) => product(index));
gen1.splice(1235, 0, product(1234, { code: "DUP-1234" }));
// Generation 2 (catalog update): inserts at the start and near the old
// 1000-item boundaries, deletions, a rename (new URL) and a product losing
// its price (drops out of the indexable set).
const gen2 = gen1.slice();
gen2.splice(4000, 3);
gen2.splice(999, 0, product(90_001));
gen2.splice(0, 0, product(90_000));
gen2.splice(5000, 0, product(90_002), product(90_003));
gen2[2500] = { ...gen2[2500], name: "Фільтр оливи перейменований" };
gen2[3100] = { ...gen2[3100], priceEuro: 0 };

const disk = { entries: gen1 };
const processA = startProcess(disk);
const processB = startProcess(disk);

const idsGen1 = await processA.getPricedProductSitemapIds();
assert.ok(idsGen1.length > 1, "The catalog is split into several files");
const filesGen1 = await Promise.all(idsGen1.map(({ id }) => processA.getPricedProductEntriesBySitemapId(id)));
await processB.getPricedProductSitemapIds(); // process B caches gen1 too

disk.entries = gen2;
processB.reload();
const idsGen2 = await processB.getPricedProductSitemapIds();
assert.deepEqual(plain(idsGen2), plain(idsGen1), "A catalog update does not change the list of sitemap files");
const filesGen2 = await Promise.all(idsGen2.map(({ id }) => processB.getPricedProductEntriesBySitemapId(id)));

for (const [label, files, generation] of [["gen1", filesGen1, gen1], ["gen2", filesGen2, gen2]]) {
  const all = urlsOf(files.flat());
  assert.equal(new Set(all).size, all.length, `${label}: no URL in two files`);
  assert.deepEqual(new Set(all), canonicalSet(generation), `${label}: every indexable canonical URL is listed once`);
  for (const file of files) {
    const urls = urlsOf(file);
    assert.deepEqual(urls, urls.slice().sort(), `${label}: deterministic order inside a file`);
    assert.ok(urls.length <= 50_000);
  }
}

const [set1, set2] = [canonicalSet(gen1), canonicalSet(gen2)];
const stable = new Set([...set1].filter((url) => set2.has(url)));
const either = new Set([...set1, ...set2]);
const changedFiles = filesGen1.filter((file, index) =>
  urlsOf(file).join("\n") !== urlsOf(filesGen2[index]).join("\n")).length;
assert.ok(changedFiles <= 8 && changedFiles < filesGen1.length, `Only files holding changed products differ (${changedFiles})`);

// Every child rendered from either generation, in any combination: what a
// crawler sees when ISR entries and PM2 processes disagree. Checked for all
// 2^N mixes at once: no mix duplicates a URL iff no two different files
// overlap in any pair of generations; no mix drops a URL both generations
// list iff that URL sits in the same file in both.
const sets = [filesGen1, filesGen2].map((files) => files.map((file) => new Set(urlsOf(file))));
for (const left of sets) {
  for (const right of sets) {
    for (let i = 0; i < left.length; i += 1) {
      for (let j = 0; j < right.length; j += 1) {
        if (i === j) continue;
        for (const url of left[i]) assert.ok(!right[j].has(url), `Mixed generations list ${url} in files ${i} and ${j}`);
      }
    }
  }
}
for (const url of stable) {
  const file = sets[0].findIndex((set) => set.has(url));
  assert.ok(file >= 0 && sets[1][file].has(url), `Gap in a mixed sitemap: ${url} changed files`);
}
// And a concrete mix, as a crawler would read it.
const mixed = urlsOf(filesGen1.flatMap((file, index) => (index % 2 ? filesGen2[index] : file)));
assert.equal(new Set(mixed).size, mixed.length);
const mixedSet = new Set(mixed);
for (const url of stable) assert.ok(mixedSet.has(url), `Gap: ${url}`);
for (const url of mixed) assert.ok(either.has(url), `Unknown URL ${url}`);

// The old positional cut fails this very scenario (guards the test itself).
const positional = (generation) => {
  const unique = [...new Set(urlsOf(generation.filter(isIndexableProduct)))];
  return Array.from({ length: Math.ceil(unique.length / 1000) }, (_, index) => unique.slice(index * 1000, index * 1000 + 1000));
};
const oldMix = [...positional(gen1).slice(0, 3), ...positional(gen2).slice(3)].flat();
const oldUnique = new Set(oldMix);
const oldProblems = (oldMix.length - oldUnique.size) + [...stable].filter((url) => !oldUnique.has(url)).length;
assert.ok(oldProblems > 0, "Positional chunks duplicate or drop URLs across generations");

// The same catalog in another source order yields byte-identical files.
const shuffled = gen2.filter((entry) => entry.code !== "DUP-1234").reverse();
const processC = startProcess({ entries: shuffled });
const filesShuffled = await Promise.all(idsGen2.map(({ id }) => processC.getPricedProductEntriesBySitemapId(id)));
const processE = startProcess({ entries: gen2.filter((entry) => entry.code !== "DUP-1234") });
const gen2NoDup = await Promise.all(idsGen2.map(({ id }) => processE.getPricedProductEntriesBySitemapId(id)));
assert.deepEqual(plain(filesShuffled.map(urlsOf)), plain(gen2NoDup.map(urlsOf)), "Partition contents do not depend on source order");

// The first record keeps a shared canonical URL; the full list is in source order.
assert.ok(!filesGen1.flat().some((entry) => entry.code === "DUP-1234"));
const all1 = await processA.getAllPricedProductSitemapEntries();
assert.equal(all1[0].code, gen1[0].code, "The flat list keeps the snapshot order (static params, lookups)");
assert.equal(all1.length, set1.size);

// Snapshot outage: no ids (index answers 503), children fail instead of
// caching an empty file; recovery restores the same file list.
const outage = { entries: [] };
const processD = startProcess(outage);
assert.deepEqual(plain(await processD.getPricedProductSitemapIds()), []);
await assert.rejects(processD.getPricedProductEntriesBySitemapId("0"), /unavailable/);
assert.deepEqual(plain(await processD.getPricedProductEntriesBySitemapId("999")), [], "Out-of-range id is an empty file");
outage.entries = gen2;
processD.reload();
assert.deepEqual(plain(await processD.getPricedProductSitemapIds()), plain(idsGen1));

console.log(`PASS product sitemap generations: ${idsGen1.length} stable files, ${changedFiles} changed by the update, no duplicates or gaps across mixed generations, deterministic order, outage-safe.`);
