import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./preload.cjs";

const load = createRequire(import.meta.url);
const dir = await mkdtemp(join(tmpdir(), "partson-auto-search-"));
const source = join(dir, "models.json");
process.env.AUTO_MODEL_SITEMAP_SNAPSHOT_PATH = source;
process.env.AUTO_MODEL_BREAKDOWN_SNAPSHOT_DIR = dir;
// Use the real sitemap and metadata without an ISR store or live 1C.
load("next/cache").unstable_cache = fn => fn;
const autoSeo = load.resolve("../app/lib/auto-seo.ts");
load.cache[autoSeo] = { loaded: true, exports: { fetchBrandModels: async () => null } };
const { collectIndexableModelKeys, getIndexableAutoModelKeys, rankBrandModels } = load("../app/lib/auto-directory-data.ts");
const { getAutoSitemapEntries } = load("../app/lib/sitemap-sections.ts");
const { generateMetadata } = load("../app/auto/[brand]/[model]/page.tsx");
const filename = key => join(dir, createHash("sha1").update(key).digest("hex"));
const products = (key, totalProducts) => writeFile(filename(key) + ".json", JSON.stringify({
  version: 2, savedAt: new Date().toISOString(),
  data: { totalProducts, groups: [{ label: "Фільтри" }], categories: [] },
}));
const now = Date.now;
try {
  const verifiedKeys = Array.from({ length: 22 }, (_, i) => "AUDI::A" + (i + 1));
  await Promise.all(verifiedKeys.map((key, i) => products(key, i === 20 ? 9 : 10)));
  await writeFile(filename(verifiedKeys[21]) + ".empty", "");
  // Ranking is by exact generation, independently of the SEO threshold.
  const entries = ["A21", "A10", "A22", "A2", "A2", "A39", "A6 II", "A6 I", "A40", "A41"]
    .map(name => ({ name, yearFrom: null, yearTo: null }));
  await products("AUDI::A6 I", 19);
  await products("AUDI::A6 II", 83);
  await products("AUDI::A40", -1);
  await writeFile(filename("AUDI::A41") + ".json", "{");
  const ranked = await rankBrandModels("AUDI", entries);
  assert.deepEqual(ranked.map(model => [model.name, model.productCount]), [
    ["A6 II", 83], ["A6 I", 19], ["A2", 10], ["A10", 10], ["A21", 9],
    ["A22", 0], ["A39", null], ["A40", null], ["A41", null],
  ]);
  assert.equal(entries[0].name, "A21");
  assert.deepEqual(await rankBrandModels("AUDI", []), []);
  const indexableKeys = await collectIndexableModelKeys(verifiedKeys);
  assert.deepEqual(indexableKeys, verifiedKeys.slice(0, 20));
  const missing = "TOYOTA::CAMRY V40";
  assert.deepEqual(await collectIndexableModelKeys([missing]), []);
  assert.deepEqual(await collectIndexableModelKeys([missing], [missing]), [missing]);
  await writeFile(source, JSON.stringify({ verifiedKeys, indexableKeys }));
  const start = now();
  let paths;
  for (const minutes of [0, 10, 20]) {
    Date.now = () => start + minutes * 60_000;
    const models = (await getAutoSitemapEntries()).map(entry => entry.path)
      .filter(path => path.startsWith("/auto/audi/"));
    assert.equal(models.length, 20);
    if (paths) assert.deepEqual(models, paths);
    paths = models;
    for (const key of verifiedKeys) {
      const model = key.split("::")[1].toLowerCase();
      const meta = await generateMetadata({ params: Promise.resolve({ brand: "audi", model }) });
      assert.equal(meta.robots.index, models.includes("/auto/audi/" + model), key);
    }
    // Requests may rewrite breakdowns. Only sync publishes new eligibility.
    await products(verifiedKeys[0], 3);
    await products(verifiedKeys[20], 17);
  }
  await writeFile(source, "{");
  assert.deepEqual([...(await getIndexableAutoModelKeys())], indexableKeys);
  const next = await collectIndexableModelKeys(verifiedKeys, indexableKeys);
  assert.ok(!next.includes(verifiedKeys[0]) && next.includes(verifiedKeys[20]));
  await writeFile(source, JSON.stringify({ verifiedKeys, indexableKeys: next }));
  assert.deepEqual([...(await getIndexableAutoModelKeys())], next);
  console.log("PASS model sitemap and metadata stay consistent across warm-ups and partial writes");
} finally {
  Date.now = now;
  await rm(dir, { recursive: true, force: true });
}
