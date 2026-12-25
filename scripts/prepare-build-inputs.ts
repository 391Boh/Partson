import { oneCRequest } from "../app/api/_lib/oneC";
import { getProductTreeNodesUncached } from "../app/lib/product-tree";
import { AUTO_FIELDS } from "../app/components/autoFields";
import { fetchNewArrivalSectionStock, NEW_ARRIVAL_SECTIONS } from "../app/lib/new-arrivals-stock";

// Fail before the long generators if live inputs cannot be prepared. Record
// the same keys used by storefront rendering, without mutating the 1C service.
async function main() {
  const tree = await oneCRequest("getprod", { method: "POST", body: {}, retries: 0, timeoutMs: 10_000, cacheTtlMs: 60_000 });
  if (tree.status < 200 || tree.status >= 300) throw new Error(`1C getprod returned ${tree.status}; check access/configuration and retry sync:catalog.`);
  await getProductTreeNodesUncached(); // Also reject malformed or empty 2xx responses.
  const auto = await oneCRequest("getauto", { method: "POST", body: { [AUTO_FIELDS.brand]: "AUDI" }, retries: 0, timeoutMs: 10_000 });
  if (auto.status < 200 || auto.status >= 300) throw new Error(`1C getauto returned ${auto.status}; check access/configuration and retry sync:catalog.`);
  console.log("[build-inputs] category and vehicle sources are available");
  // /nove-nadkhodzhennya renders the in-stock products of each new-arrival
  // section at build time. Nothing else requests these section-wide lists, so
  // without them a snapshot-only build rejected the release ("missing 1C
  // inputs (allgoods)"). One section at a time with a longer budget than the
  // page's 5 s: sync is not on a visitor's path.
  for (const section of NEW_ARRIVAL_SECTIONS) {
    await fetchNewArrivalSectionStock(section, { timeoutMs: 20_000, retries: 2 }).catch((error: unknown) => {
      throw new Error(`1C in-stock list for "${section}" failed (${error instanceof Error ? error.message : String(error)}); retry sync:catalog.`);
    });
  }
  console.log(`[build-inputs] new-arrival stock for ${NEW_ARRIVAL_SECTIONS.length} sections recorded`);
}

main().catch((error) => { console.error(`[build-inputs] ${error.message}`); process.exitCode = 1; });
