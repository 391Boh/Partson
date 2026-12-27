import type { Metadata } from "next";
import BlogCoverImage from "app/components/BlogCoverImage";
import Link from "app/components/SmartLink";
import {
  ArrowDown,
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

import BlogFinder from "./BlogFinder";
import { BlogComposerGate } from "app/blog/BlogAdminGate";
import { getPublishedBlogPostsOrThrow } from "app/lib/blog";
import { buildPageMetadata } from "app/lib/seo-metadata";
import { safeJsonLd } from "app/lib/safe-json-ld";
import { CRITICAL_CSS_PRECEDENCE, resolveCriticalCssHref } from "app/lib/critical-css";
import { getSiteUrl } from "app/lib/site-url";

export const revalidate = 3600;

const description = "Як підібрати запчастини за VIN, перевірити гальма, вибрати моторну оливу й фільтри для ТО. Статті та контрольні списки від редакції PartsON.";

export async function generateMetadata(): Promise<Metadata> {
  const [featured] = await getPublishedBlogPostsOrThrow();
  return buildPageMetadata({
    image: blogSocialImage(featured),
    title: "Блог — статті про автозапчастини та ТО",
    description,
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
      description,
      breadcrumb: { "@id": `${url}#breadcrumbs` },
      inLanguage: "uk-UA",
      isPartOf: { "@id": `${siteUrl}#website` },
      primaryImageOfPage,
      mainEntity: { "@id": `${url}#blog` },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      "@id": `${url}#breadcrumbs`,
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Головна", item: siteUrl },
        { "@type": "ListItem", position: 2, name: "Блог PartsON", item: url },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "Blog",
      inLanguage: "uk-UA",
      mainEntityOfPage: { "@id": `${url}#page` },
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
      blogPost: posts.map((p) => ({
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
        <div className="blog-drawing" aria-hidden="true">
        <svg className="blog-rotor" viewBox="-200 -200 400 400" fill="none" stroke="currentColor" aria-hidden="true">
          {[176, 168, 112, 104, 80, 38, 33].map(r => <circle key={r} r={r} />)}
          <circle r="190" strokeDasharray="1 5" strokeWidth="8" />
          <circle r="60" strokeDasharray="4 4" />
          <path d="M-200 0H200M0-200V200" strokeDasharray="16 4 2 4" />
          {Array.from({ length: 5 }, (_, i) => <circle key={i} cy="-60" r="10" transform={`rotate(${72 * i})`} />)}
          {Array.from({ length: 18 }, (_, i) => (
            <g key={i} transform={`rotate(${20 * i})`}>
              <path d="M-21-157Q-2-140 5-121" strokeWidth="3" strokeLinecap="round" />
              <circle cx="4" cy="-156" r="3" /><circle cx="14" cy="-141" r="3" /><circle cx="20" cy="-125" r="3" />
            </g>
          ))}
        </svg>
        </div>
        <div className="page-shell-inline">
          <nav className="blog-breadcrumb" aria-label="Навігація сторінки">
            <Link href="/">Головна</Link>
            <span aria-hidden="true">/</span>
            <span aria-current="page">Блог PartsON</span>
            {posts.length > 0 && <a className="blog-index-link" href="#blog-materials">
              До статей <ArrowDown size={16} aria-hidden="true" />
            </a>}
          </nav>
          <div className="blog-masthead-layout">
            {/* The H1 names what the page is ("блог", "автозапчастини"); the
                old slogan-only heading gave search engines no topic. */}
            <h1 className="font-display">
              <span className="blog-title-line">Блог про автозапчастини</span>{" "}
              <span className="blog-title-line blog-title-accent">та догляд за авто</span>
            </h1>
            <div className="blog-masthead-description">
              <p>
                Практичні поради від команди PartsON. Від підбору деталей за VIN до сезонного ТО.
              </p>
              {posts.length > 0 && <BlogFinder entries={posts.map(({ title, excerpt, slug }) => ({
                title, excerpt, href: blogPostPath(slug),
              }))} />}
            </div>
          </div>
        </div>
        <div className="blog-ruler" aria-hidden="true" />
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
                <h2 className="font-display blog-archive-heading">Інші статті <span>{rest.length}</span></h2>
                <div className="blog-card-grid">
                  {rest.map(({ post, cover }, index) => (
                    <Link
                      key={post.slug}
                      href={blogPostPath(post.slug)}
                      className={`blog-story-card${index === 0 && rest.length > 3 && rest.length % 3 === 1 ? " blog-story-card--wide" : ""}`}
                    >
                      <div className="blog-story-image">
                        {cover ? (
                          <BlogCoverImage
                            src={cover.src}
                            alt={cover.alt}
                            fill
                            quality={75}
                            loading="lazy"
                            sizes={index === 0 && rest.length > 3 && rest.length % 3 === 1
                              ? "(max-width: 767px) 100vw, (max-width: 1279px) 54vw, 680px"
                              : "(max-width: 639px) 100vw, (max-width: 1023px) 50vw, 33vw"}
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
      <section className="blog-about" aria-labelledby="blog-about-title">
        <div className="page-shell-inline">
          <div className="blog-about-heading">
            <h2 id="blog-about-title" className="font-display">Розбираємося в деталях</h2>
            <p>
              Поради для власників авто та механіків — зрозумілою мовою, з увагою
              до сумісності й надійності.
            </p>
          </div>
          <ul className="blog-topic-list">
            <li>
              <Link href="/pidbir-za-vin">
                <Wrench size={26} aria-hidden="true" />
                <span className="blog-topic-name">Підбір запчастин</span>
                <span className="blog-topic-text">
                  VIN, артикул та OEM-код. Як перевіряти сумісність і вибирати між
                  оригіналом та аналогом.
                </span>
                <span className="blog-topic-cta">Підбір за VIN <ArrowUpRight size={20} aria-hidden="true" /></span>
              </Link>
            </li>
            <li>
              <Link href="/manufacturers">
                <ShieldCheck size={26} aria-hidden="true" />
                <span className="blog-topic-name">Виробники та якість</span>
                <span className="blog-topic-text">
                  Bosch, SKF, Febi, Sachs та інші бренди. На що звертати увагу при
                  виборі деталей.
                </span>
                <span className="blog-topic-cta">Усі бренди <ArrowUpRight size={20} aria-hidden="true" /></span>
              </Link>
            </li>
            <li>
              <Link href="/groups/detali-dlya-to">
                <Gauge size={26} aria-hidden="true" />
                <span className="blog-topic-name">Обслуговування авто</span>
                <span className="blog-topic-text">
                  Олива, фільтри, гальма й ремінь ГРМ. Ознаки зносу та поради з
                  догляду за автомобілем.
                </span>
                <span className="blog-topic-cta">Деталі для ТО <ArrowUpRight size={20} aria-hidden="true" /></span>
              </Link>
            </li>
          </ul>
          <div className="blog-catalog-bridge">
            <p className="font-display">Вже знаєте, яка деталь потрібна?</p>
            <Link href="/katalog">
              Знайти в каталозі <ArrowRight size={20} aria-hidden="true" />
            </Link>
          </div>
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
