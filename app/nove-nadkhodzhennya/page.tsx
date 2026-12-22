import { arrivalPhotos } from "app/lib/landing-page-images";
import { primaryPageImage } from "app/lib/directory-seo-image";
import type { Metadata } from "next";
import { Suspense } from "react";
import CatalogCriticalStyles from "app/components/CatalogCriticalStyles";
import Image from "next/image";
import Link from "app/components/SmartLink";
import { ArrowDown, ArrowRight, ArrowUpRight, Wrench, SprayCan, Wind, Lightbulb, Flashlight, Hammer, Drill, Shovel, Gauge, TriangleAlert, Armchair, Smartphone, Cable, Antenna, RectangleHorizontal, CarFront, Luggage, Package, Truck, Store, Clock3, type LucideIcon } from "lucide-react";
import ManufacturerCatalogProducts from "app/manufacturers/[slug]/ManufacturerCatalogProducts";
import { buildCatalogCategoryPath, buildManufacturerPathFromLabel } from "app/lib/catalog-links";
import { fetchCatalogProductsByQuery, fetchEuroRate, type CatalogProduct } from "app/lib/catalog-server";
import { HOME_ARRIVAL_IMAGES } from "app/generated/home-arrival-images";
import { HOME_ARRIVAL_CARDS } from "app/lib/home-arrivals";
import { getGroupProductPreview } from "app/lib/group-product-image";
import { withoutCostPrice } from "app/lib/public-catalog-product";
import { resolveWithTimeout } from "app/lib/resolve-with-timeout";
import { safeJsonLd } from "app/lib/safe-json-ld";
import { buildPageMetadata } from "app/lib/seo-metadata";
import { getSiteUrl } from "app/lib/site-url";
import { VITOL_GROUP_SECTION, VITOL_GROUPS, type VitolGroup } from "app/lib/vitol-groups";

export const revalidate = 3600;
const PATH = "/nove-nadkhodzhennya";
const TITLE = "Автотовари у Львові: інструмент, автохімія, аксесуари";
const PAGE_NAME = "Нові надходження автотоварів";
const DESCRIPTION = "Нові автотовари в PartsON: ручний інструмент, домкрати, компресори, автохімія, автолампи й аксесуари VITOL, VOIN, AREON, ALLOID. Доставка по Україні, самовивіз у Львові.";
const KEYWORDS = ["автотовари Львів", "нові надходження автотоварів", "автохімія Львів", "інструмент для авто", "аксесуари для авто", "домкрати", "компресор автомобільний", "автолампи LED", "освіжувач повітря для авто", "VITOL", "VOIN", "AREON"];
const IN_STOCK_LIMIT = 12;
const FAQ = [
  { question: "Що входить у нові групи товарів?", answer: "Автохімія та догляд, освіжувачі повітря, ручний і будівельний інструмент, домкрати, компресори й шиноремонт, автолампи й ліхтарі, щітки склоочисника, автоелектрика та аксесуари для салону й подорожей." },
  { question: "Як дізнатися, чи є товар у наявності?", answer: "Відкрийте потрібну групу: ціни й наявність показано в каталозі. Частина асортименту доступна в магазині у Львові, решта — під замовлення. Менеджер підтвердить наявність і строк постачання." },
  { question: "Як отримати замовлення?", answer: "Самовивіз — з вул. Перфецького, 8 у Львові. Також доставляємо Новою Поштою по Україні. Менеджер узгодить спосіб отримання після оформлення замовлення." },
];
export function generateMetadata(): Metadata {
  return buildPageMetadata({ title: TITLE, description: DESCRIPTION, canonicalPath: PATH, image: arrivalPhotos[0], keywords: KEYWORDS, openGraphTitle: `${PAGE_NAME} | PartsON` });
}

// All group names, destinations and featured photos are available without
// live catalogue reads. Optional stock streams separately below the groups.
const GROUP_DETAILS: Record<VitolGroup, { description: string; icon: LucideIcon }> = {
  "Освіжувачі повітря": { description: "Гелеві, підвісні та ароматичні саше", icon: Wind },
  "Автохімія та догляд": { description: "Поліролі, шампуні, очисники та омивачі", icon: SprayCan },
  "Щітки склоочисника": { description: "Щітки та гумки для чистого скла", icon: Wind },
  "Автолампи": { description: "LED і галогенні лампи для авто", icon: Lightbulb },
  "Фари та ліхтарі": { description: "Автомобільне та переносне освітлення", icon: Flashlight },
  "Ручний інструмент": { description: "Ключі, головки, тріскачки та викрутки", icon: Wrench },
  "Інструмент для ремонту авто": { description: "Спеціальний інструмент для майстерні", icon: Wrench },
  "Свердла, диски та абразив": { description: "Оснащення для свердління й обробки", icon: Drill },
  "Будівельний інструмент": { description: "Інструмент для монтажу та ремонту", icon: Hammer },
  "Садовий інструмент": { description: "Інструмент та інвентар для саду", icon: Shovel },
  "Домкрати": { description: "Підкатні, ромбоподібні, телескопічні", icon: Wrench },
  "Компресори та шиноремонт": { description: "Компресори, манометри, ремонт шин", icon: Gauge },
  "Аварійний набір водія": { description: "Аптечки, троси, знаки та вогнегасники", icon: TriangleAlert },
  "Чохли на кермо та сидіння": { description: "Захист і комфорт у салоні", icon: Armchair },
  "Аксесуари для салону": { description: "Килимки, органайзери та дрібниці для авто", icon: CarFront },
  "Гаджети та зарядні пристрої": { description: "Зарядки, кабелі, тримачі та адаптери", icon: Smartphone },
  "Автоелектрика": { description: "Проводи, клеми, запобіжники та сигнали", icon: Cable },
  "Антени": { description: "Автомобільні антени та аксесуари", icon: Antenna },
  "Номерні рамки": { description: "Рамки для номерних знаків", icon: RectangleHorizontal },
  "Зовнішні аксесуари": { description: "Бризковики, дефлектори та інші аксесуари", icon: CarFront },
  "Багажник і подорож": { description: "Автотовари для дороги та перевезень", icon: Luggage },
  "Інші автотовари": { description: "Корисні доповнення до автомобіля", icon: Package },
};
const COLLECTIONS = [
  { id: "accessories", title: "Аксесуари для щоденних поїздок", short: "Аксесуари", description: "Комфорт у салоні, порядок у багажнику та потрібні дрібниці в дорозі.", sections: ["Аксесуари"] },
  { id: "tools", title: "Інструмент для ваших справ", short: "Інструмент", description: "Від набору ключів до обладнання для гаража, ремонту й саду.", sections: ["Інструмент"] },
  { id: "care", title: "Догляд, світло та електрика", short: "Догляд і світло", description: "Чисте скло, доглянуте авто, освітлення та автомобільна електрика.", sections: ["Оливи, рідини та автохімія", "Склоочисники та омивачі", "Освітлення", "Електрика та електроніка"] },
];
const cardInfo = new Map(HOME_ARRIVAL_CARDS.map(card => [card.group, card]));
const groups = VITOL_GROUPS.map(group => {
  const card = cardInfo.get(group);
  const preview = getGroupProductPreview({ categoryLabel: VITOL_GROUP_SECTION[group], itemLabel: group });
  return { label: group, ...GROUP_DETAILS[group], section: VITOL_GROUP_SECTION[group], brands: card?.brands, image: card ? HOME_ARRIVAL_IMAGES[card.code].src : preview?.url, href: buildCatalogCategoryPath(VITOL_GROUP_SECTION[group], group, { expandHierarchy: true }) };
});
const NEW_ARRIVAL_GROUPS = new Set<string>(VITOL_GROUPS);
// Brands named on the arrival cards, each linked to its manufacturer page.
const BRANDS = Array.from(new Set(HOME_ARRIVAL_CARDS.flatMap((card) => card.brands.split("·").map((brand) => brand.trim()).filter(Boolean))))
  .map((label) => ({ label, href: buildManufacturerPathFromLabel(label) }));
const groupCountLabel = (count: number) => {
  const tens = count % 100;
  const units = count % 10;
  const word = tens >= 11 && tens <= 14 ? "груп" : units === 1 ? "група" : units >= 2 && units <= 4 ? "групи" : "груп";
  return `${count} ${word}`;
};
const collectionGroups = COLLECTIONS.map((collection) => ({
  ...collection,
  items: groups.filter((group) => collection.sections.includes(group.section)),
}));
const loadInStock = async (sectionNames: string[]) => {
  const lists = await Promise.all(
    sectionNames.map((section) =>
      resolveWithTimeout(
        () =>
          fetchCatalogProductsByQuery({
            page: 1,
            limit: 60,
            group: section,
            onlyInStock: true,
            pricedItemsOnly: true,
            forceAllgoodsSource: true,
            includePriceEnrichment: true,
            timeoutMs: 5000,
            retries: 0,
          }).then((result) => result.items),
        [] as CatalogProduct[],
        5500
      ).catch(() => [] as CatalogProduct[])
    )
  );
  const byGroup = new Map<string, CatalogProduct[]>();
  const seen = new Set<string>();
  for (const item of lists.flat()) {
    const group = NEW_ARRIVAL_GROUPS.has(item.group || "") ? item.group! : NEW_ARRIVAL_GROUPS.has(item.subGroup || "") ? item.subGroup! : "";
    if (!group || !item.code || !item.name || (item.quantity ?? 0) <= 0 || seen.has(item.code)) continue;
    seen.add(item.code);
    byGroup.set(group, [...(byGroup.get(group) || []), item]);
  }
  const usable = Array.from(byGroup.values()).map((items) =>
    items.sort((a, b) => Number(b.hasPhoto === true) - Number(a.hasPhoto === true))
  );
  const picked: CatalogProduct[] = [];
  for (let round = 0; picked.length < IN_STOCK_LIMIT && usable.some((items) => items.length > round); round += 1) {
    for (const items of usable) {
      if (items[round] && picked.length < IN_STOCK_LIMIT) picked.push(items[round]);
    }
  }
  return { products: picked, groupsWithStock: usable.length };
};


async function InStockArrivals() {
  const { products, groupsWithStock } = await loadInStock(Array.from(new Set(Object.values(VITOL_GROUP_SECTION))));
  const rate = products.length ? await resolveWithTimeout(() => fetchEuroRate(), null, 800).catch(() => null) : null;
  if (!products.length || !rate) return (
    <div className="arrivals-stock-note"><Store size={22} aria-hidden="true" /><p><strong>Перевірте наявність у каталозі</strong><span>Оберіть групу вище — актуальна наявність і ціни є на сторінках товарів.</span></p></div>
  );
  return <section className="arrivals-stock" aria-labelledby="arrivals-in-stock">
    <header className="arrivals-section-heading"><div><h2 id="arrivals-in-stock">Вже в наявності</h2><p>Товари з {groupsWithStock} груп у магазині на Перфецького, 8.</p></div><Store size={24} aria-hidden="true" /></header>
    <ManufacturerCatalogProducts products={products.map(withoutCostPrice)} euroRate={rate} />
  </section>;
}

export default function NewArrivalsPage() {
  const siteUrl = getSiteUrl();
  const jsonLd = [
    { "@context": "https://schema.org", "@type": "CollectionPage", primaryImageOfPage: primaryPageImage(siteUrl, arrivalPhotos[0]), name: PAGE_NAME, headline: TITLE, description: DESCRIPTION, url: `${siteUrl}${PATH}`, inLanguage: "uk-UA", isPartOf: { "@type": "WebSite", name: "PartsON", url: siteUrl }, about: BRANDS.map(brand => ({ "@type": "Brand", name: brand.label })), mainEntity: { "@type": "ItemList", numberOfItems: groups.length, itemListElement: groups.map((group, index) => ({ "@type": "ListItem", position: index + 1, name: group.label, url: `${siteUrl}${group.href}`, ...(group.image ? { image: `${siteUrl}${group.image}` } : {}) })) } },
    { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, name: "Головна", item: siteUrl }, { "@type": "ListItem", position: 2, name: "Нові надходження", item: `${siteUrl}${PATH}` }] },
    { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: FAQ.map(entry => ({ "@type": "Question", name: entry.question, acceptedAnswer: { "@type": "Answer", text: entry.answer } })) },
  ];
  return (
    <div className="arrivals-page">
      <CatalogCriticalStyles target="arrivals" />
      <script id="new-arrivals-jsonld" type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      <div className="page-shell-inline">
        <nav className="arrivals-breadcrumb" aria-label="Навігаційні хлібні крихти"><Link href="/">Головна</Link><span aria-hidden="true">/</span><span aria-current="page">Нові надходження</span></nav>
        <header className="arrivals-hero">
          <div className="arrivals-hero-copy">
            <h1>Нові надходження<br /> <span>автотоварів.</span></h1>
            <p>Більше можливостей для авто й гаража. Інструмент, автодогляд та аксесуари — знайдіть своє серед {VITOL_GROUPS.length} груп.</p>
            <Link href="#arrivals-categories" className="arrivals-primary-link">Обрати групу<ArrowRight size={19} aria-hidden="true" /></Link>
            <div className="arrivals-hero-delivery"><Truck size={17} aria-hidden="true" /><span>Доставка по Україні · Самовивіз у Львові</span></div>
          </div>
          <div className="arrivals-hero-products" aria-hidden="true">
            {arrivalPhotos.map(({ url, alt }, index) => <Image key={url} src={url} alt={alt} width={224} height={224} unoptimized loading={index === 0 ? "eager" : "lazy"} className={`arrivals-hero-product arrivals-hero-product-${index}`} />)}
            <span>Для авто. Для гаража. Для ваших справ.</span>
          </div>
        </header>
        <div className="arrivals-benefits"><p><Package size={19} aria-hidden="true" /><span><strong>{groupCountLabel(VITOL_GROUPS.length)} товарів</strong> в одному місці</span></p><p><Clock3 size={19} aria-hidden="true" /><span>Під замовлення — <strong>1–3 дні</strong></span></p><p><Store size={19} aria-hidden="true" /><span>Перфецького, 8, <strong>Львів</strong></span></p></div>
        <nav id="arrivals-categories" className="arrivals-section-nav" aria-label="Групи нового надходження">
          {collectionGroups.map(collection => <Link key={collection.id} href={`#arrivals-${collection.id}`}><span>{collection.short}</span><span className="arrivals-section-nav-count">{collection.items.length}</span><ArrowDown size={16} aria-hidden="true" /></Link>)}
        </nav>
        <div className="arrivals-collections">
          {collectionGroups.map(collection => {
            const { items } = collection;
            return <section id={`arrivals-${collection.id}`} key={collection.id} className="arrivals-collection" aria-labelledby={`arrivals-${collection.id}-title`}>
              <header className="arrivals-section-heading"><div><h2 id={`arrivals-${collection.id}-title`}>{collection.title}</h2><p>{collection.description}</p></div><span>{groupCountLabel(items.length)}</span></header>
              <ul className="arrivals-category-grid">{items.map(group => {
                const Icon = group.icon;
                return <li key={group.label}><Link href={group.href} prefetch={false} className="arrivals-category" aria-label={`Переглянути товари: ${group.label}`}>
                  <span className={`arrivals-category-visual${group.image ? " has-photo" : ""}`}>{group.image ? <Image src={group.image} alt="" width={112} height={112} unoptimized loading="lazy" /> : <Icon size={29} strokeWidth={1.5} aria-hidden="true" />}</span>
                  <span className="arrivals-category-copy"><span className="arrivals-category-title">{group.label}</span><span className="arrivals-category-description">{group.description}</span>{group.brands && <span className="arrivals-category-brands">{group.brands}</span>}</span>
                  <ArrowUpRight className="arrivals-category-arrow" size={19} aria-hidden="true" />
                </Link></li>;
              })}</ul>
            </section>;
          })}
        </div>
        <section className="arrivals-brands" aria-labelledby="arrivals-brands-title">
          <div className="arrivals-brands-copy">
            <h2 id="arrivals-brands-title">Бренди нових надходжень</h2>
            <p>До асортименту PartsON у Львові додано {VITOL_GROUPS.length} груп автотоварів: ручний і спеціальний інструмент, домкрати, компресори, автохімію й засоби догляду, автолампи, освіжувачі повітря та аксесуари для салону. Ціни й наявність кожного товару — на його сторінці в каталозі.</p>
          </div>
          <ul className="arrivals-brand-list">{BRANDS.map(brand => <li key={brand.label}><Link href={brand.href} prefetch={false}>{brand.label}<ArrowUpRight size={15} aria-hidden="true" /></Link></li>)}</ul>
        </section>
        <Suspense fallback={null}><InStockArrivals /></Suspense>
        <section className="arrivals-help" aria-labelledby="arrivals-help-title"><div><h2 id="arrivals-help-title">Від вибору —<br />до вашого авто.</h2><p>Відкрийте потрібну групу, перевірте наявність та оформіть замовлення. Строк постачання підтвердить менеджер.</p><Link href="/katalog" className="arrivals-catalog-link">Перейти до всього каталогу<ArrowRight size={18} aria-hidden="true" /></Link></div><div className="arrivals-faq">{FAQ.map(entry => <details key={entry.question}><summary>{entry.question}<span aria-hidden="true">+</span></summary><p>{entry.answer}</p></details>)}</div></section>
      </div>
    </div>
  );
}
