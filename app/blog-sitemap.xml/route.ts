import { getPublishedBlogPostsOrThrow } from "app/lib/blog";
import { buildBlogSitemapEntries } from "app/lib/blog-sitemap";
import { getConfiguredSitemapLastModified } from "app/lib/sitemap-dates";
import { buildUrlSetXml, createSitemapXmlResponse } from "app/lib/sitemap-xml";
import { getSiteUrl } from "app/lib/site-url";

// force-dynamic re-runs this on every request, which makes a `revalidate`
// window meaningless — dropped rather than left as dead/misleading config.
export const dynamic = "force-dynamic";

export async function GET() {
  const siteUrl = getSiteUrl();
  const fallbackLastModified = getConfiguredSitemapLastModified("/blog-sitemap.xml");
  const posts = await getPublishedBlogPostsOrThrow();

  const entries = buildBlogSitemapEntries(posts, fallbackLastModified);

  return createSitemapXmlResponse(buildUrlSetXml(siteUrl, entries));
}
