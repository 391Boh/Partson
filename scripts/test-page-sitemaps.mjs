import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import "./preload.cjs";

const load = createRequire(import.meta.url);
process.env.NEXT_PUBLIC_SITE_URL = "https://partson.shop";
process.env.SITE_CONTENT_LAST_MODIFIED = "2099-01-01";
delete process.env.NEXT_PUBLIC_SITE_CONTENT_LAST_MODIFIED;
const { getConfiguredSitemapLastModified } = load("../app/lib/sitemap-dates.ts");
const { informationSections, getInformationMetadata, getInformationHeroPhoto } = load("../app/inform/section-config.ts");
const { directorySeoImage } = load("../app/lib/directory-seo-image.ts");
const { getInformationSitemapEntries, getOtherPagesSitemapEntries } = load("../app/lib/sitemap-sections.ts");
const information = await getInformationSitemapEntries();
const pages = await getOtherPagesSitemapEntries();
const firstImage = path => pages.find(page => page.path === path)?.images?.[0]?.loc;

assert.equal(firstImage("/auto"), directorySeoImage("auto").url);
assert.match(firstImage("/"), /^\/storefront\/photos\//);
assert.match(firstImage("/partnership"), /^\/images\/partnership-/);
assert.equal(pages.find(page => page.path === "/nove-nadkhodzhennya").images.length, 3);
const titles = new Set(), descriptions = new Set();
for (const { key, seoDescription } of informationSections) {
  const metadata = getInformationMetadata(key);
  assert.equal(metadata.alternates.canonical, `/inform/${key}`);
  assert.equal(metadata.openGraph.url, metadata.alternates.canonical);
  assert.equal(metadata.description, seoDescription);
  assert.ok(metadata.description.length <= 160 && metadata.description.endsWith("."));
  assert.ok(metadata.title.absolute.length <= 60);
  assert.ok(!titles.has(metadata.title.absolute) && !descriptions.has(metadata.description), key);
  titles.add(metadata.title.absolute);
  descriptions.add(metadata.description);
  const page = information.find(item => item.path === `/inform/${key}`);
  assert.equal(page.images[0].loc, getInformationHeroPhoto(key).src);
}
for (const section of [information, pages]) {
  const sectionPath = section === information ? "/information-sitemap.xml" : "/other-pages-sitemap.xml";
  assert.equal(getConfiguredSitemapLastModified(sectionPath), section.map(page => page.lastModified).sort().at(-1));
  for (const page of section) {
    assert(Date.parse(page.lastModified) <= Date.now(), "Ignore an invalid future date in site configuration");
    for (const image of page.images ?? []) await access("public" + image.loc);
  }
}

// Simulate the interval between a snapshot outage and its recovery.
const source = load.resolve("../app/lib/product-sitemap.ts");
let ids = [];
load.cache[source] = { loaded: true, exports: {
  getPricedProductSitemapIds: async () => ids,
  getPricedProductEntriesBySitemapId: async () => [{ code: "TEST" }],
} };
const lastmod = load.resolve("../app/lib/product-sitemap-lastmod.ts");
load.cache[lastmod] = { loaded: true, exports: {
  getLatestStoredProductLastModified: async () => "2031-01-01T00:00:00.000Z",
} };
const { GET } = load("../app/sitemap.xml/route.ts");
const unavailable = await GET();
assert.equal(unavailable.status, 503);
assert.equal(unavailable.headers.get("cache-control"), "no-store");
ids = [{ id: "0" }];
const recovered = await GET();
assert.equal(recovered.status, 200);
const xml = await recovered.text();
assert.match(xml, /product\/sitemap\/0\.xml/);
assert.equal(xml.split("2031-01-01").length - 1, 1, "A product change affects only its own chunk");
console.log("PASS sitemap photos, dates, unavailable catalog and recovery");
