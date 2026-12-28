import { ViewTransition, type CSSProperties } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ChevronDown,
  Menu,
  Award,
  ChevronRight,
  CreditCard,
  Info,
  MapPin,
  Phone,
  RefreshCcw,
  ShieldCheck,
  Truck,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

import {
  INFORMATION_SECTION_ACCENTS,
  INFORMATION_UPDATED_AT,
  getInformationHeroPhoto,
  getInformationPath,
  informationSections,
  type InformationSectionKey,
} from './section-config';
import { informationToc, sectionContent } from './sections';
import { PHONE_DISPLAY, PHONE_RAW } from './ui';
import OpenChatButton from 'app/components/OpenChatButton';
import InformationSectionsPrefetch from './InformationSectionsPrefetch';
import {
  directoryActionIconClass,
  directoryIconTileClass,
  directoryListCardClass,
} from 'app/components/catalog-directory-styles';

type InformationPageClientProps = {
  initialSectionKey: InformationSectionKey;
};

// ─── Іконки й акценти розділів ─────────────────────────────────────────────
const SECTION_ICONS: Record<InformationSectionKey, LucideIcon> = {
  delivery: Truck,
  payment: CreditCard,
  about: Info,
  location: MapPin,
  privacy: ShieldCheck,
  warranty: Award,
  returns: RefreshCcw,
  diagnostics: Wrench,
};

// Navigations inside the info section carry this type so the page frame
// (root snapshot) stays static and only the named regions animate.
const NAV_TRANSITION = ['info-nav'];

const formatUpdatedAt = (iso: string) =>
  new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));

// ─── Головний компонент ────────────────────────────────────────────────────
export default function InformationPageClient({ initialSectionKey }: InformationPageClientProps) {
  const section = informationSections.find((s) => s.key === initialSectionKey) || informationSections[0];
  const [accentA, accentB] = INFORMATION_SECTION_ACCENTS[section.key];
  const { Content } = sectionContent[section.key];
  const toc = informationToc(section.key);
  const related = section.related.map((key) => informationSections.find((s) => s.key === key)!).filter(Boolean);
  const photo = getInformationHeroPhoto(section.key);

  return (
    <div
      className="info-page relative min-h-screen pb-8 text-slate-900 sm:pb-12"
      style={{ '--info-a': accentA, '--info-b': accentB } as CSSProperties}
    >
      <InformationSectionsPrefetch paths={informationSections.map((s) => getInformationPath(s.key))} />
      <link rel="preload" as="image" media="(max-width: 767px)" imageSrcSet={photo.phoneSrcSet} imageSizes="100vw" fetchPriority="high" />
      <link rel="preload" as="image" media="(min-width: 768px)" imageSrcSet={photo.srcSet} imageSizes="(min-width: 1440px) 100vw, 1440px" fetchPriority="high" />
      {/* Hero */}
      <section className="info-hero relative isolate overflow-hidden">
        <ViewTransition key={section.key} name="info-hero" share="info-hero" enter="info-hero" exit="info-hero" default="none">
          <div className="info-hero-stage relative">
            <div className="info-hero-media">
              <picture>
                <source media="(max-width: 767px)" srcSet={photo.phoneSrcSet} sizes="100vw" />
                <img
                  src={photo.src}
                  srcSet={photo.srcSet}
                  sizes="(min-width: 1440px) 100vw, 1440px"
                  alt={photo.alt}
                  fetchPriority="high"
                  decoding="async"
                  className="info-hero-photo"
                  style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
                />
              </picture>
              <span className="info-hero-shade" aria-hidden="true" />
            </div>

            <div className="page-shell-inline info-hero-content">
              <nav aria-label="Навігаційні хлібні крихти">
                <ol className="info-hero-crumbs flex flex-wrap items-center gap-1.5 text-xs font-medium">
                  <li><Link href="/">Головна</Link></li>
                  <li aria-hidden="true"><ChevronRight size={12} /></li>
                  <li aria-current="page">{section.title}</li>
                </ol>
              </nav>

              <div className="info-hero-copy">
                <h1 className="info-hero-title">{section.pageHeading}</h1>
                <p className="info-in info-read info-hero-lead" style={{ '--i': 2 } as CSSProperties}>
                  {section.contentLead || section.intro}
                </p>

                <div className="info-in info-read info-hero-meta flex flex-wrap items-center gap-x-5 gap-y-2" style={{ '--i': 3 } as CSSProperties}>
                  <a
                    href={`tel:${section.heroPhone?.raw ?? PHONE_RAW}`}
                    aria-label={section.heroPhone ? `${section.heroPhone.label}: ${section.heroPhone.display}` : undefined}
                    className="info-hero-phone inline-flex items-center gap-2"
                  >
                    <Phone size={15} strokeWidth={2} aria-hidden="true" />
                    {section.heroPhone ? `${section.heroPhone.label}: ${section.heroPhone.display}` : PHONE_DISPLAY}
                  </a>
                  {section.heroKicker && <span>{section.heroKicker}</span>}
                  <span className="inline-flex items-center gap-2">
                    <span className="info-accent-dot h-1.5 w-1.5 rounded-full" aria-hidden="true" />
                    Оновлено <time dateTime={section.updatedAt ?? INFORMATION_UPDATED_AT}>{formatUpdatedAt(section.updatedAt ?? INFORMATION_UPDATED_AT)}</time>
                  </span>
                </div>
              </div>

              <dl className="info-facts relative grid">
                {section.facts.map((fact) => (
                  <div key={fact.label} className="info-fact">
                    <dt className="info-read info-fact-label">{fact.label}</dt>
                    <dd className="directory-heading info-fact-value">{fact.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </ViewTransition>
      </section>

      <div className="page-shell-inline info-body relative z-[1]">
        <div className="info-layout grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[256px_minmax(0,1fr)] lg:gap-10">
          <aside className="info-in-side info-sidebar min-w-0 lg:sticky lg:top-24">
            <nav aria-label="Зміст сторінки" className="info-toc-desktop hidden lg:block">
              <p>На цій сторінці</p>
              <ol>
                {toc.map(item => (
                  <li key={item.id}>
                    <a href={`#${item.id}`} className="info-read">{item.label}</a>
                  </li>
                ))}
              </ol>
            </nav>

            <details className="info-directory">
              <summary><Menu size={18} aria-hidden="true" />Усі розділи інформації<ChevronDown size={18} aria-hidden="true" /></summary>
              <nav aria-label="Розділи інформації">
                <ul>
                  {informationSections.map(tab => {
                    const Icon = SECTION_ICONS[tab.key];
                    return (
                      <li key={tab.key}>
                        <Link href={getInformationPath(tab.key)} transitionTypes={NAV_TRANSITION}
                          aria-current={tab.key === section.key ? 'page' : undefined}>
                          <Icon size={18} aria-hidden="true" />
                          <span>{tab.title}<small>{tab.subtitle}</small></span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </nav>
            </details>
          </aside>

          {/* Контент розділу */}
          <div className="min-w-0 select-text">
            <ViewTransition key={section.key} name="info-content" share="info-content" enter="info-content" exit="info-content" default="none">
              <div>
                <nav aria-label="Зміст сторінки" className="info-toc-rail swipe-rail -mx-1 mb-6 flex gap-2 px-1 pb-1 [--swipe-rail-pad:0.25rem] lg:hidden">
                  {toc.map((item) => (
                    <a
                      key={item.id}
                      href={`#${item.id}`}
                      className="shrink-0 rounded-full border border-slate-200 bg-white/90 px-3.5 py-1.5 text-[12.5px] font-semibold text-slate-600 shadow-sm transition hover:border-sky-200 hover:text-sky-800"
                    >
                      {item.label}
                    </a>
                  ))}
                </nav>

                <article className="info-article">
                  <Content />

                  {/* FAQ */}
                  <section id="faq" aria-labelledby="information-faq-title" className="info-text-section scroll-mt-28">
                    <div className="info-section-body min-w-0">
                      <h2 id="information-faq-title" className="mb-4 text-[23px] leading-[1.2] text-[#13202f] sm:text-[28px]">
                        Часті запитання
                      </h2>
                      <div className="space-y-3">
                        {section.faqs.map((faq, index) => (
                          <details key={faq.question} id={`faq-${index + 1}`} open={index === 0} className="info-faq group scroll-mt-36 rounded-[14px] border border-slate-200/90 bg-white px-4 transition-colors sm:px-5">
                            <summary className="flex cursor-pointer list-none items-start gap-4 rounded-xl py-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky-500 [&::-webkit-details-marker]:hidden">
                              <h3 className="flex-1 text-[16.5px] leading-[1.45] text-[#13202f] transition-colors group-hover:text-sky-800">{faq.question}</h3>
                              <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-slate-400 transition-[transform,color] duration-300 group-open:rotate-90 group-open:text-sky-700">
                                <ChevronRight size={18} aria-hidden="true" />
                              </span>
                            </summary>
                            <p className="info-read max-w-[42rem] pb-5 pr-10 text-[15.5px] leading-[1.75]">{faq.answer}</p>
                          </details>
                        ))}
                      </div>
                    </div>
                  </section>

                  {/* Пов'язані розділи */}
                  <section aria-labelledby="information-related-title" className="info-text-section">
                    <div className="info-section-body min-w-0">
                      <h2 id="information-related-title" className="mb-4 text-[19px] text-[#13202f] sm:text-[21px]">
                        Пов’язані розділи
                      </h2>
                      <ul className="info-related-grid grid gap-3">
                        {related.map((item) => {
                          const Icon = SECTION_ICONS[item.key];
                          return (
                            <li key={item.key}>
                              <Link
                                href={getInformationPath(item.key)}
                                transitionTypes={NAV_TRANSITION}
                                className={`${directoryListCardClass} info-related-link group`}
                              >
                                <span className={directoryIconTileClass}>
                                  <Icon size={20} strokeWidth={1.8} className="text-sky-700" aria-hidden="true" />
                                </span>
                                <span className="info-related-text min-w-0">
                                  <span className="directory-card-title block text-[16px] text-[#13202f]">{item.title}</span>
                                  <span className="info-read info-read-muted mt-1 block text-[14.5px] leading-[1.55]">{item.intro}</span>
                                </span>
                                <span className={`${directoryActionIconClass} info-related-arrow`}>
                                  <ArrowRight size={15} aria-hidden="true" />
                                </span>
                              </Link>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  </section>
                </article>
              </div>
            </ViewTransition>

            {/* CTA */}
            <aside
              aria-label="Допомога з вибором автозапчастин"
              className="info-cta relative isolate mt-6 overflow-hidden rounded-[22px] p-6 text-white sm:p-8"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- decorative static photo below the fold */}
              <img
                src="/images/directories/parts-workbench-v1-960.webp"
                srcSet="/images/directories/parts-workbench-v1-960.webp 960w, /images/directories/parts-workbench-v1.webp 1920w"
                sizes="(max-width: 1023px) 100vw, 960px"
                alt=""
                aria-hidden="true"
                loading="lazy"
                decoding="async"
                className="info-cta-photo"
              />
              <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
                <div className="max-w-2xl">
                  <h2 className="text-[22px] text-white [text-shadow:none] sm:text-[26px]">
                    Допоможемо знайти потрібну запчастину
                  </h2>
                  <p className="info-read info-read-on-dark mt-2 text-[15.5px] leading-[1.7]">
                    Надішліть VIN, артикул або дані автомобіля — перевіримо сумісність і наявність та запропонуємо оптимальні варіанти.
                  </p>
                </div>
                <div className="flex shrink-0 flex-col gap-2.5 sm:min-w-[220px]">
                  <OpenChatButton
                    message={`Вітаю! Потрібна допомога з розділом «${section.title}». Хочу підібрати запчастину для автомобіля.`}
                    label="Написати в чат"
                    title="Відкрити чат із менеджером PartsON"
                    className="info-chat-link"
                  />
                  <Link
                    href="/katalog"
                    className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-white/20 bg-white/10 px-5 text-[14px] font-bold text-white backdrop-blur transition hover:-translate-y-0.5 hover:bg-white/15 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white/20"
                  >
                    Перейти до каталогу
                    <ChevronRight size={15} aria-hidden="true" />
                  </Link>
                </div>
              </div>
            </aside>
          </div>
        </div>
      </div>
    </div>
  );
}
