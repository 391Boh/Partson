import type { BlogPost } from "./blog";
import { getBlogEditorialCover } from "./blog-editorial-images";
import { toPublicBlogImageSrc } from "./blog-media";

const latestDate = (dates: Array<string | undefined>, fallback: string) => {
  const latest = dates.reduce((latest, value) => {
    const timestamp = value ? Date.parse(value) : NaN;
    return Number.isFinite(timestamp) && timestamp > latest ? timestamp : latest;
  }, 0);
  return latest ? new Date(latest).toISOString() : fallback;
};

export function buildBlogSitemapEntries(posts: BlogPost[], templateDate: string) {
  return [
    {
      path: "/blog",
      lastModified: latestDate([templateDate, ...posts.flatMap(post => [post.updatedAt, post.publishedAt, post.createdAt])], templateDate),
      changeFrequency: "weekly" as const,
      priority: 0.78,
      images: [{ loc: "/opengraph-partson-v4.jpg" }],
    },
    ...posts.map(post => {
      const modified = latestDate([post.updatedAt, post.publishedAt, post.createdAt], templateDate);
      const image = getBlogEditorialCover(post)?.src
        || toPublicBlogImageSrc(post.imageDataUrl, post.slug, null, post.updatedAt || post.publishedAt || post.createdAt);
      return {
        path: `/blog/${encodeURIComponent(post.slug)}`,
        lastModified: modified,
        changeFrequency: "monthly" as const,
        priority: 0.68,
        // No invented article illustration when the author removed the cover.
        images: image ? [{ loc: image }] : undefined,
      };
    }),
  ];
}
