import type { BlogPost } from "app/lib/blog";
import { getBlogEditorialCover } from "app/lib/blog-editorial-images";
import { buildBlogCoverCropPath, toPublicBlogImageSrc } from "app/lib/blog-media";

export const blogPostPath = (slug: string) => `/blog/${encodeURIComponent(slug)}`;

export function blogPostCover(post: BlogPost) {
  if (!post.imageDataUrl) return undefined;
  const editorial = getBlogEditorialCover(post);
  const version = post.updatedAt || post.publishedAt || post.createdAt;
  const original = toPublicBlogImageSrc(post.imageDataUrl, post.slug, null, version);
  if (!original) return undefined;
  const variants = (["16x9", "4x3", "1x1"] as const).map(ratio =>
    editorial?.crops[ratio] || buildBlogCoverCropPath(post.slug, ratio, version)
  );
  return {
    original,
    src: editorial?.src || original,
    variants,
    alt: editorial?.alt || post.imageAlt || post.title,
    ...(editorial ? { width: 1200, height: 675 } : {}),
  };
}

export function blogSocialImage(post?: BlogPost) {
  const image = post && blogPostCover(post);
  return image ? { url: image.variants[0], alt: image.alt, width: image.width, height: image.height } : null;
}

export function blogPageImage(siteUrl: string, post?: BlogPost) {
  const cover = post && blogPostCover(post);
  if (!cover) return undefined;
  const url = new URL(cover.src, siteUrl).href;
  return {
    "@type": "ImageObject", url, contentUrl: url, caption: cover.alt,
    width: cover.width, height: cover.height, representativeOfPage: true,
  };
}
