import { PAGE_SITEMAP_SECTION_PATHS } from "app/lib/sitemap-sections";
import { getPricedProductEntriesBySitemapId, getPricedProductSitemapIds } from "app/lib/product-sitemap";
import { getLatestStoredProductLastModified } from "app/lib/product-sitemap-lastmod";
import { getConfiguredSitemapLastModified } from "app/lib/sitemap-dates";
import { buildSitemapIndexXml, createSitemapXmlResponse } from "app/lib/sitemap-xml";
import { getSiteUrl } from "app/lib/site-url";

// force-dynamic re-runs this on every request (fresh priced-product IDs each
// time), which makes a `revalidate` window meaningless — dropped rather than
// left as dead/misleading config.
export const dynamic = "force-dynamic";

export async function GET() {
  const siteUrl = getSiteUrl();
  const lastModified = getConfiguredSitemapLastModified();
  const productSitemapIds = await getPricedProductSitemapIds().catch(() => []);
  // A missing catalog snapshot must not publish a successful index that
  // silently drops every product sitemap. Retry after the cache refresh.
  if (!productSitemapIds.length) {
    return new Response("Product sitemap temporarily unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "300" },
    });
  }
  // Each product chunk carries the newest change among its products, so
  // Google re-reads only the chunks that changed.
  const productSitemaps = await Promise.all(productSitemapIds.map(async ({ id }) => {
    const entries = await getPricedProductEntriesBySitemapId(String(id)).catch(() => []);
    const latest = await getLatestStoredProductLastModified(entries.map((entry) => entry.code)).catch(() => null);
    return {
      path: `/product/sitemap/${encodeURIComponent(String(id))}.xml`,
      lastModified: latest && latest > lastModified ? latest : lastModified,
    };
  }));

  // Each directory has its own URL and image set. A price change on a
  // product page alone does not update those XML files.
  return createSitemapXmlResponse(
    buildSitemapIndexXml(siteUrl, [
      ...PAGE_SITEMAP_SECTION_PATHS.map((path) => ({
        path,
        // Blog posts can be edited independently of templates and products.
        // Its URL set carries the actual dates; do not advertise a stale
        // template timestamp for that changing sitemap in the index.
        lastModified: path === "/blog-sitemap.xml" ? undefined : getConfiguredSitemapLastModified(path),
      })),
      ...productSitemaps,
    ])
  );
}
