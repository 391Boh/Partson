import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCatalogSearch } from "./lib/catalog-search-harness.mjs";

// A rescan keeps the objects of products 1C returned unchanged, so the
// caches keyed by product objects (normalized search fields, analog
// statements) survive it instead of being rebuilt next to the old set.
const rows = [
  { Код: "0001", Артикул: "OC90", Наименование: "Фільтр масляний (OC90/ W712)", Производитель: "KNECHT", Остаток: 3, Цена: 10, Описание: "VW GOLF IV 1.4-1.6 08.97-" },
  { Код: "0002", Артикул: "W712", Наименование: "Фільтр масляний", Производитель: "MANN", Остаток: 1, Цена: 12, Описание: "VW GOLF IV 1.4 08.97-" },
  { Код: "0003", Артикул: "GDB1550", Наименование: "Колодки гальмівні", Производитель: "TRW", Остаток: 0, Цена: 40, Описание: "" },
];
let scans = 0;
const api = loadCatalogSearch(async (_endpoint, { body }) => {
  if (body.Дія) return { status: 200, text: JSON.stringify({ success: false }) };
  if (!body.ПослеКода) scans += 1;
  const after = rows.filter((row) => !body.ПослеКода || row.Код > body.ПослеКода);
  const items = after.slice(0, body.Лимит);
  const more = after.length > items.length;
  return { status: 200, text: JSON.stringify({ success: true, items, has_more: more, next_cursor: more ? items.at(-1).Код : "" }) };
});

const first = await api.fetchFullCatalogProducts();
assert.equal(first.length, 3);
assert.equal(scans, 1);
const byCode = (products) => new Map(products.map((product) => [product.code, product]));
const before = byCode(first);

// The price of one product changes in 1C; an admin edit makes the snapshot stale.
rows[1] = { ...rows[1], Цена: 15 };
api.invalidateFullCatalogSnapshot();
await api.fetchFullCatalogProducts(); // stale answer, starts the rescan
for (let i = 0; i < 50 && scans < 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
await new Promise((resolve) => setTimeout(resolve, 20));
assert.equal(scans, 2, "the stale snapshot was rescanned");
const after = byCode(await api.fetchFullCatalogProducts());

assert.equal(after.get("0001"), before.get("0001"), "an unchanged product keeps its object");
assert.equal(after.get("0003"), before.get("0003"), "an unchanged product keeps its object");
assert.notEqual(after.get("0002"), before.get("0002"), "a changed product is replaced");
assert.equal(after.get("0002").priceEuro, 15);

// The search over the rescanned snapshot still finds both sides.
const found = await api.searchCatalogIndex("W712", { filter: "all", limit: 10 });
assert.deepEqual([...found.items].map((product) => product.code).sort(), ["0001", "0002"]);

// A repeated search is answered from the pass cache, and an edit patched
// into the snapshot is seen at once (a new products array, a new cache).
assert.deepEqual((await api.searchCatalogIndex("ZX999", { filter: "all", limit: 10 })).items.length, 0);
api.patchFullCatalogSnapshotProduct("0003", { name: "Колодки гальмівні (ZX999)" });
const patched = await api.searchCatalogIndex("ZX999", { filter: "all", limit: 10 });
assert.deepEqual([...patched.items].map((product) => product.code), ["0003"], "the patched name is searched, not a cached miss");
const again = await api.searchCatalogIndex("ZX999", { filter: "all", limit: 10 });
assert.deepEqual([...again.items].map((product) => product.code), ["0003"]);

// Shared caches and flat strings.
const shared = readFileSync(new URL("../app/lib/process-shared.ts", import.meta.url), "utf8");
assert.match(shared, /globalThis\.__partsonProcessShared/);
for (const [file, key] of [
  ["app/lib/catalog-search.ts", "catalog-search:field-text"],
  ["app/lib/catalog-search.ts", "catalog-search:code-words"],
  ["app/lib/catalog-analog-index.ts", "catalog-analog-index:statements"],
  ["app/lib/vehicle-fitment.ts", "vehicle-fitment:parsed"],
  ["app/lib/catalog-server.ts", "catalog-server:analog-index"],
  ["app/lib/catalog-server.ts", "catalog-server:register-numbers-index"],
  ["app/lib/catalog-server.ts", "catalog-server:search-passes"],
  ["app/lib/catalog-analog-index.ts", "catalog-analog-index:register-groups"],
]) {
  assert(readFileSync(new URL(`../${file}`, import.meta.url), "utf8").includes(`"${key}"`) ||
    readFileSync(new URL(`../${file}`, import.meta.url), "utf8").includes(`'${key}'`), `${file} shares ${key} per process`);
}
console.log("catalog-snapshot-memory: ok");
