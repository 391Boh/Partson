import "server-only";

const LAST_MODIFIED_ENV_KEYS = [
  "SITE_CONTENT_LAST_MODIFIED",
  "NEXT_PUBLIC_SITE_CONTENT_LAST_MODIFIED",
] as const;

// Used when no date is configured: without one every non-product sitemap
// went out with no <lastmod> at all. Bump it when the catalogue pages'
// templates or structured data change site-wide.
// 2026-11-30: arrivals, loading templates, navigation and sitemap metadata.
const SITE_TEMPLATES_REVISED_AT = "2026-11-30T00:00:00.000Z";

// Significant template and structured data changes, independent of rebuilds.
// A section date covers only the pages that share the revised template.
const PAGE_REVISIONS: Record<string, string> = {
  "/pidbir-za-vin": "2026-12-22",
  "/": "2026-12-22",
  "/auto": "2026-12-22",
  "/partnership": "2026-12-22",
  "/nove-nadkhodzhennya": "2026-12-22",
  "/blog-sitemap.xml": "2026-12-22",
  "/information-sitemap.xml": "2026-12-22",
  "/groups-sitemap.xml": "2026-12-22",
  "/manufacturers-sitemap.xml": "2026-12-22",
  "/auto-sitemap.xml": "2026-12-22",
};

export const getConfiguredSitemapLastModified = (path = "") => {
  const revision = path === "/other-pages-sitemap.xml"
    ? Object.entries(PAGE_REVISIONS).filter(([key]) => !key.endsWith(".xml")).map(([, date]) => date).sort().at(-1)
    : PAGE_REVISIONS[path];
  const floor = revision ? new Date(revision).toISOString() : SITE_TEMPLATES_REVISED_AT;
  for (const key of LAST_MODIFIED_ENV_KEYS) {
    const value = process.env[key]?.trim();
    if (!value) continue;

    const date = new Date(value);
    if (date.getTime() <= Date.now()) {
      return date.toISOString() > floor ? date.toISOString() : floor;
    }
  }

  return floor;
};
