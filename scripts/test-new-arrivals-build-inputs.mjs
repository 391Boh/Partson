// /nove-nadkhodzhennya asks 1C for each new-arrival section's in-stock list at
// build time. The snapshot-only production build rejects a release when such a
// request was never recorded, so sync:catalog must send the very same requests
// — through the same function, not a hand-copied body.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const page = read("app/nove-nadkhodzhennya/page.tsx");
const lib = read("app/lib/new-arrivals-stock.ts");
const prepare = read("scripts/prepare-build-inputs.ts");
const sync = read("scripts/sync-catalog.mjs");

// The page builds its section requests only through the shared loader.
assert.match(page, /import \{ fetchNewArrivalSectionStock, NEW_ARRIVAL_SECTIONS \} from "app\/lib\/new-arrivals-stock"/);
assert.match(page, /\(\) => fetchNewArrivalSectionStock\(section\)/);
assert.match(page, /loadInStock\(NEW_ARRIVAL_SECTIONS\)/);
assert.doesNotMatch(page, /fetchCatalogProductsByQuery\(/, "no second, hand-written copy of the request on the page");

// Sync records exactly those requests, for every section, with a longer budget.
assert.match(prepare, /import \{ fetchNewArrivalSectionStock, NEW_ARRIVAL_SECTIONS \} from "\.\.\/app\/lib\/new-arrivals-stock"/);
assert.match(prepare, /for \(const section of NEW_ARRIVAL_SECTIONS\)/);
assert.match(prepare, /fetchNewArrivalSectionStock\(section, \{ timeoutMs: 20_000, retries: 2 \}\)/);
assert.match(sync, /"prepare:catalog-inputs"/, "sync:catalog runs the build-input preparation");

// The time budget is the only thing callers may change: it is not sent to 1C.
for (const field of ["limit: 60", "group: section", "onlyInStock: true", "pricedItemsOnly: true", "forceAllgoodsSource: true", "includePriceEnrichment: true"]) {
  assert(lib.includes(field), `shared request keeps ${field}`);
}
assert.match(lib, /NEW_ARRIVAL_SECTIONS: string\[\] = Array\.from\(new Set\(Object\.values\(VITOL_GROUP_SECTION\)\)\)/);

console.log("new-arrivals-build-inputs: ok");
