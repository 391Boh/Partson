import type { BlogPost } from "app/lib/blog";
import { getBlogEditorialCover } from "app/lib/blog-editorial-images";
import { buildBlogCoverCropPath, toPublicBlogImageSrc } from "app/lib/blog-media";
import { trimSeoDescription } from "app/lib/seo-metadata";

export const blogPostPath = (slug: string) => `/blog/${encodeURIComponent(slug)}`;

// Match the full headline, not the slug. An editor's replacement headline
// immediately takes precedence even if the public URL stays the same.
const editorialTitles = new Map([
  ["Фільтри на ТО: масляний, повітряний, салонний, паливний — коли міняти", "Коли міняти фільтри в авто та які потрібні на ТО"],
  ["Коли міняти ремінь ГРМ: через скільки км, ознаки зносу і комплект", "Коли міняти ремінь ГРМ — пробіг та ознаки зносу"],
  ["ТО Volkswagen Golf IV і Skoda Octavia: що міняти і які запчастини підходять", "ТО Volkswagen Golf IV і Skoda Octavia — що міняти"],
  ["Амортизатори: ознаки несправності, як перевірити і що міняти", "Як перевірити амортизатори та коли їх міняти"],
  ["Як підібрати моторну оливу: 5W-30, 5W-40 чи 10W-40 і допуски", "Як вибрати моторну оливу — 5W-30, 5W-40 чи 10W-40"],
]);

export function blogSearchTitle(title: string) {
  const headline = title.replace(/\s+/g, " ").trim();
  return editorialTitles.get(headline) ?? headline;
}

export const blogPlainText = (value: string) => value
  .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
  .replace(/^\s*(?:#{2,3}|-)\s+/gm, "")
  .replace(/\*+/g, "")
  .replace(/\s+/g, " ").trim();

export function blogDescription(post: BlogPost) {
  const excerpt = blogPlainText(post.excerpt);
  if (excerpt && excerpt !== post.title) return trimSeoDescription(excerpt);
  const body = post.content.split("\n").filter(line => !/^\s*#{2,3}\s/.test(line)).join(" ");
  return trimSeoDescription(blogPlainText(body) || post.title);
}

// The renderer inserts one illustration per paragraph. Extra upload slots
// remain available to the editor but are not part of the published article.
export function blogInlineMedia(siteUrl: string, urls: string[], alts: string[] | undefined, paragraphCount: number) {
  return urls.slice(0, paragraphCount).flatMap((src, index) => {
    if (!src || !/^(?:\/api\/blog\/og-image\/|https:\/\/)/i.test(src)) return [];
    if (!URL.canParse(src, siteUrl)) return [];
    const contentUrl = new URL(src, siteUrl).href;
    return [{ "@type": "ImageObject", contentUrl, caption: alts?.[index]?.trim() || undefined }];
  });
}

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
