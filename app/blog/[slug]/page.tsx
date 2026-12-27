import type { Metadata } from "next";
import React, { Suspense } from "react";
import Image from "next/image";
import BlogCoverImage from "app/components/BlogCoverImage";
import { blogPageImage, blogPostCover, blogPostPath, blogSocialImage } from "app/lib/blog-seo";
import Link from "app/components/SmartLink";
import { notFound } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUpRight, BookOpen, Clock, ShieldCheck, ShoppingBag } from "lucide-react";
import { blogReadingMinutes, formatBlogDate } from "app/lib/blog-presentation";
import ArticleLink from "../ArticleLink";
import ArticleReadingProgress from "../ArticleReadingProgress";

import {
  getPublishedBlogPostBySlug,
  getPublishedBlogPosts,
} from "app/lib/blog";
import { toPublicBlogImageSrc } from "app/lib/blog-media";
import { appendSeoContact, buildPageMetadata } from "app/lib/seo-metadata";
import { safeJsonLd } from "app/lib/safe-json-ld";
import { CRITICAL_CSS_PRECEDENCE, resolveCriticalCssHref } from "app/lib/critical-css";
import { getSiteUrl } from "app/lib/site-url";
import { findBlogTopics, linkBlogTopics } from "app/lib/blog-topic-links";
import { BlogActionsGate } from "app/blog/BlogAdminGate";

type BlogPostPageProps = { params: Promise<{ slug: string }> };

export const revalidate = 3600;

const RELATED_POSTS_MIN_HEIGHT = 420;

function RelatedBlogPostsFallback() {
  return (
    <section className="blog-related" aria-labelledby="blog-related-title" style={{ minHeight: RELATED_POSTS_MIN_HEIGHT }}>
      <h2 id="blog-related-title">Читайте також</h2>
      <p role="status">Завантажуємо інші статті…</p>
    </section>
  );
}

async function RelatedBlogPosts({ currentSlug, topicPaths }: { currentSlug: string; topicPaths: string[] }) {
  const topics = new Set(topicPaths);
  const otherPosts = (await getPublishedBlogPosts())
    .filter(other => other.slug !== currentSlug)
    .map(other => ({
      other,
      shared: findBlogTopics(other.content).filter(topic => topics.has(topic.href)).length,
    }))
    .sort((a, b) => b.shared - a.shared)
    .slice(0, 3)
    .map(({ other }) => other);

  if (otherPosts.length === 0) return null;

  return (
    <section className="blog-related" aria-labelledby="blog-related-title" style={{ minHeight: RELATED_POSTS_MIN_HEIGHT }}>
      <h2 id="blog-related-title">Читайте також</h2>
      <ul>
        {otherPosts.map((other) => {
          const cover = blogPostCover(other);
          return (
            <li key={other.slug}>
              <Link href={blogPostPath(other.slug)}>
                <span className="blog-related-image">
                  {cover ? (
                    <BlogCoverImage
                      src={cover.src}
                      alt={cover.alt}
                      fill
                      sizes="112px"
                      loading="lazy"
                    />
                  ) : <BookOpen size={24} aria-hidden="true" />}
                </span>
                <span className="blog-related-copy">
                  <strong>{other.title}</strong>
                  <small>{blogReadingMinutes(other.content)} хв читання</small>
                </span>
                <ArrowUpRight size={20} aria-hidden="true" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const getVideoEmbedUrl = (url: string): string | null => {
  try {
    const u = new URL(url);
    // YouTube
    const ytId =
      u.searchParams.get("v") ||
      (u.hostname === "youtu.be" ? u.pathname.slice(1) : null) ||
      (u.pathname.startsWith("/embed/") ? u.pathname.slice(7) : null) ||
      (u.pathname.startsWith("/shorts/") ? u.pathname.slice(8) : null);
    if (ytId) return `https://www.youtube.com/embed/${ytId}?rel=0`;
    // Vimeo
    if (u.hostname.includes("vimeo.com")) {
      const id = u.pathname.replace(/\//g, "");
      if (id) return `https://player.vimeo.com/video/${id}`;
    }
  } catch {
    /* ignore */
  }
  return null;
};

type BlockNode =
  | { type: "p"; lines: string[] }
  | { type: "h2"; text: string }
  | { type: "h3"; text: string }
  | { type: "ul"; items: string[] };

// `linked` (body text only) turns the first mention of each catalog topic
// into an internal link — see app/lib/blog-topic-links.ts.
const applyInline = (
  text: string,
  linked?: Set<string>,
): (string | React.ReactElement)[] => {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g);
  return parts.flatMap((part, i): (string | React.ReactElement)[] => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return [<strong key={i}>{part.slice(2, -2)}</strong>];
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return [<em key={i}>{part.slice(1, -1)}</em>];
    }
    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      return [
        <a
          key={i}
          href={linkMatch[2]}
          rel="noopener noreferrer"
          className="text-sky-600 underline decoration-sky-200 underline-offset-2 hover:text-sky-700"
        >
          {linkMatch[1]}
        </a>,
      ];
    }
    if (!linked || !part) return [part];
    return linkBlogTopics(part, linked).map((piece, j) =>
      typeof piece === "string" ? (
        piece
      ) : (
        <Link key={`${i}-${j}`} href={piece.href} prefetch={false} className="blog-topic-link">
          {piece.text}
        </Link>
      ),
    );
  });
};

// Authors rarely type "## " by hand. A standalone short line with no
// sentence-ending punctuation (or ending in "?") reads as a section title in
// practice — "Синтетична", "Як часто потрібно міняти моторну оливу?" — while
// a normal sentence almost always ends in ".", "," ";" or ":". Only promotes
// single-line paragraph blocks, so it never touches multi-line body text.
const looksLikeAutoHeading = (line: string): boolean => {
  const trimmed = line.trim();
  if (trimmed.length < 3 || trimmed.length > 100) return false;
  if (/[.,;:!]$/.test(trimmed)) return false;
  return /[?)a-zа-яіїєґ'’0-9»"]$/iu.test(trimmed);
};

const parseContent = (content: string): BlockNode[] => {
  const lines = content.split("\n");
  const blocks: BlockNode[] = [];
  let currentP: string[] = [];
  let currentUl: string[] = [];

  const flushP = () => {
    if (currentP.length === 0) return;
    if (currentP.length === 1 && looksLikeAutoHeading(currentP[0])) {
      blocks.push({ type: "h2", text: currentP[0].trim() });
    } else {
      blocks.push({ type: "p", lines: [...currentP] });
    }
    currentP = [];
  };
  const flushUl = () => {
    if (currentUl.length > 0) {
      blocks.push({ type: "ul", items: [...currentUl] });
      currentUl = [];
    }
  };

  for (const line of lines) {
    if (line.trim() === "") {
      flushP();
      flushUl();
    } else if (line.startsWith("## ")) {
      flushP();
      flushUl();
      blocks.push({ type: "h2", text: line.slice(3).trim() });
    } else if (line.startsWith("### ")) {
      flushP();
      flushUl();
      blocks.push({ type: "h3", text: line.slice(4).trim() });
    } else if (line.startsWith("- ")) {
      flushP();
      currentUl.push(line.slice(2).trim());
    } else {
      flushUl();
      currentP.push(line);
    }
  }
  flushP();
  flushUl();
  return blocks;
};

export async function generateStaticParams() {
  const posts = await getPublishedBlogPosts();
  return posts.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({
  params,
}: BlogPostPageProps): Promise<Metadata> {
  const { slug } = await params;
  const post = await getPublishedBlogPostBySlug(slug);
  if (!post) {
    return buildPageMetadata({
      title: "Статтю не знайдено",
      description: "Стаття недоступна",
      canonicalPath: "/blog",
      index: false,
      follow: true,
    });
  }
  const topicLabels = findBlogTopics(post.content).map(topic => topic.label);
  const metadata = buildPageMetadata({
    title: post.title,
    description: appendSeoContact(post.excerpt),
    canonicalPath: blogPostPath(post.slug),
    type: "article",
    keywords: [
      "блог PartsON",
      "автозапчастини Львів",
      post.title,
      ...topicLabels,
    ],
    image: blogSocialImage(post),
    openGraphTitle: post.title,
  });
  const author = `${getSiteUrl()}/authors/partson`;
  return {
    ...metadata,
    authors: [{ name: "Редакція PartsON", url: author }],
    openGraph: {
      ...metadata.openGraph,
      type: "article",
      publishedTime: post.publishedAt || post.createdAt,
      modifiedTime: post.updatedAt || post.publishedAt || post.createdAt,
      authors: [author],
      section: "Автозапчастини",
      tags: topicLabels,
    },
  };
}

export default async function BlogPostPage({ params }: BlogPostPageProps) {
  const { slug } = await params;
  const post = await getPublishedBlogPostBySlug(slug);
  if (!post) notFound();

  const siteUrl = getSiteUrl();
  const canonicalUrl = `${siteUrl}${blogPostPath(post.slug)}`;
  const published = post.publishedAt || post.createdAt;
  const updated = post.updatedAt || published;
  const cover = blogPostCover(post);
  const seoImage = cover?.variants.map(path => new URL(path, siteUrl).href);

  const contentBlocks = parseContent(post.content);
  const topics = findBlogTopics(post.content);
  const linkedTopics = new Set<string>();
  const isSameDay = (a?: string, b?: string) =>
    Boolean(a && b) && new Date(a!).toDateString() === new Date(b!).toDateString();
  // Legacy posts keep images as inline base64 — swap them for short proxy
  // URLs so the HTML doesn't carry megabytes of image data.
  const imageVersion = updated;
  const extraImages = (post.extraImages ?? []).map(
    (src, index) =>
      toPublicBlogImageSrc(src, post.slug, index, imageVersion) ?? "",
  );
  const videoEmbedUrl = post.videoUrl ? getVideoEmbedUrl(post.videoUrl) : null;
  // Not a recognized YouTube/Vimeo link but still a video URL — an uploaded
  // file (see /api/blog/upload), play it natively instead of iframe-embedding.
  const videoFileUrl = post.videoUrl && !videoEmbedUrl ? post.videoUrl : null;

  const headings = contentBlocks.flatMap((block, index) =>
    block.type === "h2" || block.type === "h3"
      ? [
          {
            id: `section-${index}`,
            title: block.text.replace(/\*\*/g, ""),
            level: block.type,
          },
        ]
      : [],
  );
  const minutes = blogReadingMinutes(post.content);
  const articleJsonLd = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    "@id": `${canonicalUrl}#article`,
    url: canonicalUrl,
    isPartOf: { "@id": `${siteUrl}/blog#blog` },
    headline: post.title,
    description: post.excerpt,
    image: seoImage,
    datePublished: published,
    dateModified: updated,
    wordCount: post.content.trim().split(/\s+/).filter(word => /[\p{L}\d]/u.test(word)).length,
    timeRequired: `PT${minutes}M`,
    hasPart: headings.map(({ id, title }) => ({
      "@type": "WebPageElement", name: title, url: `${canonicalUrl}#${id}`,
    })),
    articleSection: "Автозапчастини",
    ...(topics.length
      ? { about: topics.map((entry) => ({ "@type": "Thing", name: entry.label, url: `${siteUrl}${entry.href}` })) }
      : {}),
    inLanguage: "uk-UA",
    author: {
      "@type": "Organization",
      "@id": `${siteUrl}/authors/partson#author`,
      name: "Редакція PartsON",
      url: `${siteUrl}/authors/partson`,
      description:
        "Команда фахівців PartsON з практичним досвідом підбору автозапчастин, перевірки сумісності та обслуговування клієнтів.",
    },
    publisher: {
      "@type": "Organization",
      "@id": `${siteUrl}#organization`,
      name: "PartsON",
      logo: {
        "@type": "ImageObject",
        url: `${siteUrl}/google-logo-partson-v3.png`,
      },
    },
    mainEntityOfPage: { "@id": `${canonicalUrl}#page` },
  };
  const jsonLd = [
    articleJsonLd,
    {
      "@context": "https://schema.org",
      "@type": "WebPage",
      "@id": `${canonicalUrl}#page`,
      url: canonicalUrl,
      name: post.title,
      inLanguage: "uk-UA",
      isPartOf: { "@id": `${siteUrl}/blog#page` },
      primaryImageOfPage: blogPageImage(siteUrl, post),
      mainEntity: { "@id": articleJsonLd["@id"] },
      description: post.excerpt,
      breadcrumb: { "@id": `${canonicalUrl}#breadcrumbs` },
    },
  ];

  const breadcrumbJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "@id": `${canonicalUrl}#breadcrumbs`,
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "Головна",
        item: siteUrl.replace(/\/$/, ""),
      },
      {
        "@type": "ListItem",
        position: 2,
        name: "Блог",
        item: `${siteUrl}/blog`,
      },
      {
        "@type": "ListItem",
        position: 3,
        name: post.title,
        item: canonicalUrl,
      },
    ],
  };

  const contents = (
    <ol>
      {headings.map((heading) => (
        <li
          key={heading.id}
          className={heading.level === "h3" ? "blog-toc-subheading" : undefined}
        >
          <a href={`#${heading.id}`}>{heading.title}</a>
        </li>
      ))}
    </ol>
  );

  // Own critical CSS (see app/lib/critical-css.ts): the full ~730 KB site
  // stylesheet was render-blocking here and held back first paint.
  const criticalCssHref = resolveCriticalCssHref("blog");

  return (
    <>
      {criticalCssHref ? (
        <link rel="stylesheet" href={criticalCssHref} precedence={CRITICAL_CSS_PRECEDENCE} />
      ) : null}
    <div className="blog-page blog-article-page font-ui">
      <ArticleReadingProgress />
      <BlogActionsGate
        slug={post.slug}
        initialTitle={post.title}
        initialExcerpt={post.excerpt}
        initialContent={post.content}
        initialImageDataUrl={cover?.original}
        initialImageAlt={post.imageAlt}
        initialExtraImages={post.extraImages ? extraImages : undefined}
        initialVideoUrl={post.videoUrl}
      />
      <article>
        <header className="blog-article-header">
          <div className="page-shell-inline blog-article-navigation">
            <nav className="blog-breadcrumb" aria-label="Навігація статті">
              <Link href="/">Головна</Link>
              <span aria-hidden="true">/</span>
              <Link href="/blog">Блог</Link>
              <span aria-hidden="true">/</span>
              <span className="blog-breadcrumb-current" aria-current="page">{post.title}</span>
            </nav>
            <ArticleLink url={canonicalUrl} />
          </div>
          <div className="blog-article-hero">
            {cover && (
              <figure className="blog-article-cover">
                <BlogCoverImage
                  src={cover.src}
                  alt={cover.alt}
                  fill
                  sizes="100vw"
                  quality={75}
                  loading="eager"
                  fetchPriority="high"
                  className="blog-cover-image"
                />
              </figure>
            )}
            <div className="page-shell-inline blog-article-hero-inner">
              <div className="blog-article-intro">
                <h1 className="font-display">{post.title}</h1>
                <p className="blog-article-deck">{post.excerpt}</p>
                <div className="blog-article-byline">
                  <Link href="/authors/partson" rel="author">
                    <ShieldCheck size={18} aria-hidden="true" />
                    Редакція PartsON
                  </Link>
                  <time dateTime={published}>{formatBlogDate(published)}</time>
                  <span>
                    <Clock size={15} aria-hidden="true" />
                    {minutes} хв читання
                  </span>
                  {!isSameDay(updated, published) && (
                    <time dateTime={updated}>Оновлено {formatBlogDate(updated)}</time>
                  )}
                </div>
                <a className="blog-start-reading" href="#blog-reading-content">
                  До тексту <ArrowDown size={17} aria-hidden="true" />
                </a>
              </div>
            </div>
            <div className="blog-ruler" aria-hidden="true" />
          </div>
        </header>
        <div
          className={`page-shell-inline blog-reading-layout ${headings.length ? "blog-reading-layout--with-toc" : ""}`}
        >
          {headings.length > 0 && (
            <aside className="blog-toc">
              <nav className="blog-toc-desktop" aria-label="Зміст статті">
                <h2>У цій статті</h2>
                {contents}
              </nav>
              <details className="blog-toc-mobile">
                <summary>Зміст статті <ArrowDown size={18} aria-hidden="true" /></summary>
                <nav aria-label="Зміст статті">{contents}</nav>
              </details>
            </aside>
          )}
          <div id="blog-reading-content" tabIndex={-1} className="blog-reading-content">
            <div className="blog-prose">
              {(() => {
                let pIdx = 0;
                return contentBlocks.map((block, idx) => {
                  if (block.type === "h2")
                    return (
                      <h2 key={idx} id={`section-${idx}`}>
                        {applyInline(block.text)}
                      </h2>
                    );
                  if (block.type === "h3")
                    return (
                      <h3 key={idx} id={`section-${idx}`}>
                        {applyInline(block.text)}
                      </h3>
                    );
                  if (block.type === "ul")
                    return (
                      <ul key={idx} className={idx < 3 ? "blog-brief" : undefined}>
                        {block.items.map((item, index) => (
                          <li key={index}>{applyInline(item, linkedTopics)}</li>
                        ))}
                      </ul>
                    );
                  const img = extraImages[pIdx];
                  const imgAlt = post.extraImageAlts?.[pIdx]?.trim();
                  pIdx++;
                  return (
                    <React.Fragment key={idx}>
                      <p>
                        {block.lines.map((line, index) => (
                          <React.Fragment key={index}>
                            {applyInline(line, linkedTopics)}
                            {index < block.lines.length - 1 && <br />}
                          </React.Fragment>
                        ))}
                      </p>
                      {img && (
                        <figure className="blog-inline-figure">
                          <Image
                            src={img}
                            alt={imgAlt || `${post.title} — фото ${pIdx}`}
                            width={760}
                            height={520}
                            sizes="(max-width: 800px) calc(100vw - 32px), 740px"
                            quality={75}
                            loading="lazy"
                          />
                        </figure>
                      )}
                    </React.Fragment>
                  );
                });
              })()}
            </div>
            {(videoEmbedUrl || videoFileUrl) && (
              <section className="blog-article-video">
                <h2>Відео до статті</h2>
                <div>
                  {videoEmbedUrl ? (
                    <iframe
                      src={videoEmbedUrl}
                      title={post.title}
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                      loading="lazy"
                    />
                  ) : (
                    <video
                      src={videoFileUrl ?? undefined}
                      controls
                      playsInline
                      preload="metadata"
                    />
                  )}
                </div>
              </section>
            )}
            {topics.length > 0 && (
              <section className="blog-catalog-topics" aria-labelledby="blog-catalog-topics-title">
                <div className="blog-catalog-topics-head">
                  <ShoppingBag size={22} aria-hidden="true" />
                  <div>
                    <h2 id="blog-catalog-topics-title">Підібрати в каталозі PartsON</h2>
                    <p>Товари з цієї статті — з перевіркою сумісності за VIN або артикулом.</p>
                  </div>
                </div>
                <ul>
                  {topics.map((entry) => (
                    <li key={entry.href}>
                      <Link href={entry.href} prefetch={false}>
                        {entry.label}
                        <ArrowUpRight size={16} aria-hidden="true" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <aside className="blog-author-note">
              <ShieldCheck size={24} aria-hidden="true" />
              <div>
                <Link href="/authors/partson" rel="author">
                  Редакція PartsON
                </Link>
                <p>
                  Команда фахівців із підбору автозапчастин, перевірки OEM-кодів
                  і сумісності за VIN у Львові.
                </p>
                <Link href="/editorial-policy" className="blog-policy-link">
                  Як ми готуємо матеріали{" "}
                  <ArrowUpRight size={14} aria-hidden="true" />
                </Link>
              </div>
            </aside>
            {/* The optional list can spend eight seconds in Firestore on a
                cold cache. Stream it after the complete article and its SEO
                data, with room reserved for the usual three related rows. */}
            <Suspense fallback={<RelatedBlogPostsFallback />}>
              <RelatedBlogPosts currentSlug={post.slug} topicPaths={topics.map(topic => topic.href)} />
            </Suspense>
            <div className="blog-article-next">
              <Link href="/blog">
                <ArrowLeft size={18} aria-hidden="true" />
                Усі статті блогу
              </Link>
              <Link href="/katalog">
                До каталогу запчастин{" "}
                <ArrowUpRight size={18} aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>
      </article>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbJsonLd) }}
      />
    </div>
    </>
  );
}
