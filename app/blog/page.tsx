import type { Metadata } from "next";
import BlogCoverImage from "app/components/BlogCoverImage";
import Link from "app/components/SmartLink";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Clock,
  Wrench,
  ShieldCheck,
  Gauge,
} from "lucide-react";
import { blogReadingMinutes, formatBlogDate } from "app/lib/blog-presentation";
import { blogPageImage, blogPostCover, blogPostPath, blogSocialImage } from "app/lib/blog-seo";

import { BlogComposerGate } from "app/blog/BlogAdminGate";
import { getPublishedBlogPostsOrThrow } from "app/lib/blog";
import { appendSeoContact, buildPageMetadata } from "app/lib/seo-metadata";
import { safeJsonLd } from "app/lib/safe-json-ld";
import { CRITICAL_CSS_PRECEDENCE, resolveCriticalCssHref } from "app/lib/critical-css";
import { getSiteUrl } from "app/lib/site-url";

export const revalidate = 3600;

export async function generateMetadata(): Promise<Metadata> {
  const [featured] = await getPublishedBlogPostsOrThrow();
  return buildPageMetadata({
    image: blogSocialImage(featured),
    title: "Блог — статті про автозапчастини та ТО",
    description: appendSeoContact(
      "Практичні статті про вибір запчастин, моторної оливи та обслуговування автомобіля. Пояснюємо характеристики деталей і вимоги до їхньої сумісності.",
    ),
    canonicalPath: "/blog",
    keywords: [
      "блог автозапчастини",
      "як вибрати запчастини",
      "підбір автодеталей",
      "надійні бренди запчастин",
      "діагностика несправностей авто",
      "технічне обслуговування автомобіля",
      "поради автомеханіка",
      "запчастини Львів",
      "купити автозапчастини",
    ],
    openGraphTitle:
      "Блог PartsON — корисні статті про запчастини та обслуговування авто",
  });
}

export default async function BlogPage() {
  const posts = await getPublishedBlogPostsOrThrow();
  const featured = posts[0];
  const featuredCover = featured && blogPostCover(featured);
  const rest = posts.slice(1).map(post => ({ post, cover: blogPostCover(post) }));

  const siteUrl = getSiteUrl();
  const url = `${siteUrl}/blog`;
  const primaryImageOfPage = blogPageImage(siteUrl, featured);
  const blogJsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      "@id": `${url}#page`,
      url,
      name: "Блог PartsON",
      inLanguage: "uk-UA",
      isPartOf: { "@id": `${siteUrl}#website` },
      primaryImageOfPage,
      mainEntity: { "@id": `${url}#blog` },
    },
    {
      "@context": "https://schema.org",
      "@type": "Blog",
      "@id": `${url}#blog`,
      image: primaryImageOfPage,
      name: "Блог PartsON — автозапчастини",
      url,
      description:
        "Корисні статті про підбір автозапчастин, надійні бренди та технічне обслуговування авто від фахівців PartsON у Львові.",
      publisher: {
        "@type": "Organization",
        "@id": `${siteUrl}#organization`,
        name: "PartsON",
        logo: {
          "@type": "ImageObject",
          url: `${siteUrl}/google-logo-partson-v3.png`,
        },
      },
      blogPost: posts.slice(0, 10).map((p) => ({
        "@type": "BlogPosting",
        "@id": `${siteUrl}${blogPostPath(p.slug)}#article`,
        headline: p.title,
        description: p.excerpt,
        url: `${siteUrl}${blogPostPath(p.slug)}`,
        datePublished: p.publishedAt || p.createdAt,
        dateModified: p.updatedAt || p.publishedAt || p.createdAt,
        author: {
          "@type": "Organization",
          "@id": `${siteUrl}/authors/partson#author`,
          name: "Редакція PartsON",
          url: `${siteUrl}/authors/partson`,
        },
        image: blogPageImage(siteUrl, p),
      })),
    },
  ];

  // Own critical CSS (see app/lib/critical-css.ts): the full ~730 KB site
  // stylesheet was render-blocking here and held back first paint.
  const criticalCssHref = resolveCriticalCssHref("blog");

  return (
    <>
      {criticalCssHref ? (
        <link rel="stylesheet" href={criticalCssHref} precedence={CRITICAL_CSS_PRECEDENCE} />
      ) : null}
    <div className="blog-page font-ui">
      <BlogComposerGate />
      <header className="blog-masthead">
        <div className="page-shell-inline">
          <nav className="blog-breadcrumb" aria-label="Навігація сторінки">
            <Link href="/">Головна</Link>
            <span aria-hidden="true">/</span>
            <span>Блог PartsON</span>
          </nav>
          <div className="blog-masthead-layout">
            <div>
              {/* The H1 names what the page is ("блог", "автозапчастини"); the
                  old slogan-only heading gave search engines no topic. */}
              <h1 className="font-display">
                Блог про автозапчастини{" "}
                <br />
                <span>та обслуговування авто</span>
              </h1>
            </div>
            <div className="blog-masthead-description">
              <p>
                Як вибрати запчастини, розібратися в брендах і вчасно подбати про
                автомобіль. Практичні статті від команди PartsON у Львові.
              </p>
              <a href="#blog-materials" className="blog-index-link">
                Переглянути статті <ArrowRight size={18} aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
      </header>
      <section
        id="blog-materials"
        className="page-shell-inline blog-posts"
        aria-label="Статті про автозапчастини та обслуговування авто"
      >
        {featured ? (
          <>
            <Link href={blogPostPath(featured.slug)} className="blog-feature">
              <div className="blog-feature-image">
                {featuredCover ? (
                  <BlogCoverImage
                    src={featuredCover.src}
                    alt={featuredCover.alt}
                    fill
                    quality={75}
                    loading="eager"
                    fetchPriority="high"
                    sizes="(max-width: 1280px) 100vw, 1260px"
                  />
                ) : (
                  <BookOpen size={64} strokeWidth={1} aria-hidden="true" />
                )}
              </div>
              <div className="blog-feature-copy">
                <div className="blog-post-meta">
                  <time dateTime={featured.publishedAt || featured.createdAt}>
                    {formatBlogDate(featured.publishedAt || featured.createdAt)}
                  </time>
                  <span>
                    <Clock size={14} aria-hidden="true" />
                    {blogReadingMinutes(featured.content)} хв читання
                  </span>
                </div>
                <h2 className="font-display">{featured.title}</h2>
                <p>{featured.excerpt}</p>
                <span className="blog-read-link">
                  Читати статтю <ArrowUpRight size={22} aria-hidden="true" />
                </span>
              </div>
            </Link>
            {rest.length > 0 && (
              <div className="blog-more-posts">
                <h2 className="font-display">Ще більше корисного</h2>
                <div className="blog-card-grid">
                  {rest.map(({ post, cover }) => (
                    <Link
                      key={post.slug}
                      href={blogPostPath(post.slug)}
                      className="blog-story-card"
                    >
                      <div className="blog-story-image">
                        {cover ? (
                          <BlogCoverImage
                            src={cover.src}
                            alt={cover.alt}
                            fill
                            quality={75}
                            loading="lazy"
                            sizes="(max-width: 639px) 100vw, (max-width: 1023px) 50vw, 33vw"
                          />
                        ) : (
                          <BookOpen
                            size={40}
                            strokeWidth={1.2}
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <div className="blog-story-copy">
                        <div className="blog-post-meta">
                          <time dateTime={post.publishedAt || post.createdAt}>
                            {formatBlogDate(post.publishedAt || post.createdAt)}
                          </time>
                          <span>
                            {blogReadingMinutes(post.content)} хв читання
                          </span>
                        </div>
                        <h3>{post.title}</h3>
                        <p>{post.excerpt}</p>
                        <span className="blog-read-link">
                          Читати <ArrowUpRight size={18} aria-hidden="true" />
                        </span>
                      </div>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="blog-empty">
            <BookOpen size={44} strokeWidth={1.5} aria-hidden="true" />
            <h2>Готуємо корисні матеріали</h2>
            <p>
              Статті про вибір запчастин та догляд за авто незабаром зʼявляться
              тут.
            </p>
            <Link href="/katalog">
              Переглянути каталог <ArrowRight size={18} aria-hidden="true" />
            </Link>
          </div>
        )}
      </section>
      <section className="page-shell-inline blog-about">
        <div className="blog-about-heading">
          <h2 className="font-display">Розбираємося в деталях</h2>
          <p>
            Поради для власників авто та механіків — зрозумілою мовою, з увагою
            до сумісності й надійності.
          </p>
        </div>
        <div className="blog-topic-grid">
          <Link href="/katalog">
            <Wrench size={24} aria-hidden="true" />
            <h3>Підбір запчастин</h3>
            <p>
              VIN, артикул та OEM-код. Як перевіряти сумісність і вибирати між
              оригіналом та аналогом.
            </p>
            <span className="blog-topic-cta">До каталогу <ArrowUpRight size={16} aria-hidden="true" /></span>
          </Link>
          <Link href="/manufacturers">
            <ShieldCheck size={24} aria-hidden="true" />
            <h3>Виробники та якість</h3>
            <p>
              Bosch, SKF, Febi, Sachs та інші бренди. На що звертати увагу при
              виборі деталей.
            </p>
            <span className="blog-topic-cta">Усі бренди <ArrowUpRight size={16} aria-hidden="true" /></span>
          </Link>
          <Link href="/groups/detali-dlya-to">
            <Gauge size={24} aria-hidden="true" />
            <h3>Обслуговування авто</h3>
            <p>
              Олива, фільтри, гальма й ремінь ГРМ. Ознаки зносу та поради з
              догляду за автомобілем.
            </p>
            <span className="blog-topic-cta">Деталі для ТО <ArrowUpRight size={16} aria-hidden="true" /></span>
          </Link>
        </div>
        <div className="blog-catalog-bridge">
          <p>Вже знаєте, яка деталь потрібна?</p>
          <Link href="/katalog">
            Знайти в каталозі <ArrowRight size={20} aria-hidden="true" />
          </Link>
        </div>
      </section>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(blogJsonLd) }}
      />
    </div>
    </>
  );
}
