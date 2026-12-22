import type { BlogPost } from "./blog";
import { blogPostCover, blogPostPath } from "app/lib/blog-seo";

const latestDate = (dates: Array<string | undefined>, fallback: string) => {
  const latest = dates.reduce((latest, value) => {
    const timestamp = value ? Date.parse(value) : NaN;
    return Number.isFinite(timestamp) && timestamp > latest ? timestamp : latest;
  }, 0);
  return latest ? new Date(latest).toISOString() : fallback;
};

export function buildBlogSitemapEntries(posts: BlogPost[], templateDate: string) {
  const featured = posts[0] && blogPostCover(posts[0]);
  return [
    {
      path: "/blog",
      lastModified: latestDate([templateDate, ...posts.flatMap(post => [post.updatedAt, post.publishedAt, post.createdAt])], templateDate),
      changeFrequency: "weekly" as const,
      priority: 0.78,
      images: featured ? [{ loc: featured.src }] : undefined,
    },
    ...posts.map(post => {
      const modified = latestDate([post.updatedAt, post.publishedAt, post.createdAt], templateDate);
      const image = blogPostCover(post);
      return {
        path: blogPostPath(post.slug),
        lastModified: modified,
        changeFrequency: "monthly" as const,
        priority: 0.68,
        // No invented article illustration when the author removed the cover.
        images: image ? [{ loc: image.src }] : undefined,
      };
    }),
  ];
}
