import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Suspense } from "react";
import "./preload.cjs";

const load = createRequire(import.meta.url);
const original = process.cwd();
const root = await mkdtemp(join(tmpdir(), "partson-brand-html-"));
const group = { label: "Фільтри", slug: "filtry", filterValue: "Фільтри", productCount: 8, subgroups: [] };
const producers = ["INA", "BOSCH", "FEBI BILSTEIN", "KYB", "CONTINENTAL", "CORTECO"].map(label => ({
  label, slug: label.toLowerCase().replace(" ", "-"), productCount: 8,
  groupsCount: 1, topGroups: [group],
}));
const producerTotalCounts = Object.fromEntries(producers.map(item => [item.slug, 25]));
const walk = function* (node) {
  if (Array.isArray(node)) {
    for (const child of node) yield* walk(child);
  } else if (node?.props) {
    yield node;
    if (node.type !== Suspense) yield* walk(node.props.children);
  }
};
try {
  await mkdir(join(root, ".cache"));
  await writeFile(join(root, ".cache", "seo-counts.json"), JSON.stringify({
    producers, producerTotalCounts, groups: [group], totalProductCount: 48,
  }));
  // Import before switching to isolated snapshot paths. No external lookup
  // may delay the server shell, including for a snapshot without categories.
  let queries = 0;
  const catalog = load.resolve("../app/lib/catalog-server.ts");
  load.cache[catalog] = { loaded: true, exports: {
    fetchCatalogProductsByQuery: async () => { queries++; throw new Error("1C timeout"); },
    fetchConfirmedEuroRate: async () => 50,
  } };
  load("next/cache").unstable_cache = fn => fn;
  const page = load("../app/manufacturers/[slug]/page.tsx");
  process.chdir(root);
  for (const { slug, label } of producers) {
    const props = { params: Promise.resolve({ slug }) };
    const meta = await page.generateMetadata(props);
    assert.ok(meta.title.absolute.startsWith(label + " — "));
    assert.ok(meta.title.absolute.includes("фільтри"));
    assert.ok(meta.title.absolute.length <= 60 && meta.description.length <= 160);
    assert.match(meta.description, /25 товарів/);
    if (label === "KYB") assert.match(meta.description, /Каяба/);
    const nodes = [...walk(await page.default(props))];
    const title = nodes.find(node => node.type === "h1");
    assert.ok(title?.props.children.props.title.includes(label));
    assert.ok(nodes.some(node => node.props.className === "mfr-group-link" && node.props.href.includes("producer=")));
    assert.ok(nodes.some(node => node.type === Suspense));
    assert.equal(queries, 0, "The inventory request belongs inside Suspense");
  }
  console.log("PASS manufacturer shell, counts, category links and metadata use only local snapshots");
} finally {
  process.chdir(original);
  await rm(root, { recursive: true, force: true });
}
