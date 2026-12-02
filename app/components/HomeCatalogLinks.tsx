import Link from "next/link";
import Image from "next/image";
import { ArrowRight, CarFront, Car, Factory, Layers3, type LucideIcon } from "lucide-react";

import HomeHeading from "./HomeHeading";
import { buildAutoBrandPath, buildGroupPath, buildManufacturerPathFromLabel } from "app/lib/catalog-links";
import { CAR_BRANDS, GROUPS, PRODUCERS } from "app/lib/home-popular-links";

// Crawlable server-rendered catalogue links: each group shows a short,
// open set of its most-used destinations and one "all" link to the full
// directory. The backdrop is a composition of real catalogue parts.

const POPULAR_MODELS: Array<[path: string, label: string]> = [
  ["/auto/ford/focus-ii", "Ford Focus II"],
  ["/auto/volkswagen/caddy-iii", "VW Caddy III"],
  ["/auto/skoda/octavia-ii", "Škoda Octavia II"],
  ["/auto/opel/astra-h", "Opel Astra H"],
  ["/auto/renault/megane-ii", "Renault Megane II"],
  ["/auto/renault/logan-i", "Renault Logan I"],
  ["/auto/volkswagen/golf-iv", "VW Golf IV"],
  ["/auto/volkswagen/passat-b6", "VW Passat B6"],
  ["/auto/volkswagen/transporter-t5", "VW Transporter T5"],
  ["/auto/opel/vivaro-a", "Opel Vivaro A"],
  ["/auto/skoda/fabia-i", "Škoda Fabia I"],
  ["/auto/volkswagen/passat-b5", "VW Passat B5"],
  ["/auto/renault/kangoo-ii", "Renault Kangoo II"],
  ["/auto/opel/combo-c", "Opel Combo C"],
  ["/auto/skoda/octavia-iii", "Škoda Octavia III"],
];


const CARDS: Array<{
  title: string;
  icon: LucideIcon;
  allHref: string;
  allLabel: string;
  visible: number;
  links: Array<[string, string]>;
}> = [
  {
    title: "Групи запчастин",
    icon: Layers3,
    allHref: "/groups",
    allLabel: "Усі групи запчастин",
    visible: 10,
    links: GROUPS.map((label) => [buildGroupPath(label), label]),
  },
  {
    title: "Запчастини за маркою",
    icon: Car,
    allHref: "/auto",
    allLabel: "Усі марки авто",
    visible: 11,
    links: CAR_BRANDS.map(([name, label]) => [buildAutoBrandPath(name), label]),
  },
  {
    title: "Популярні моделі",
    icon: CarFront,
    allHref: "/auto",
    allLabel: "Усі моделі авто",
    visible: 8,
    links: POPULAR_MODELS,
  },
  {
    title: "Виробники",
    icon: Factory,
    allHref: "/manufacturers",
    allLabel: "Усі виробники",
    visible: 12,
    links: PRODUCERS.map(([name, label]) => [buildManufacturerPathFromLabel(name), label]),
  },
];

function CatalogLinkList({ links }: { links: Array<[string, string]> }) {
  return (
    <ul className="home-catalog-link-list">
      {links.map(([href, label]) => (
        <li key={href}>
          <Link href={href} prefetch={false}>{label}</Link>
        </li>
      ))}
    </ul>
  );
}

export default function HomeCatalogLinks() {
  return (
    <section aria-labelledby="home-catalog-links-title" className="home-catalog-hub font-ui">
      {/* Real catalogue parts, cut out of their product photos, framing the
          section: one cluster on each side edge and a few small parts along
          the bottom. Decorative, lazy, low priority. */}
      <div className="home-catalog-backdrop" aria-hidden="true">
        <Image className="home-catalog-parts home-catalog-parts--left" src="/images/home/catalog-parts-left-v1.webp" alt="" width={440} height={720} loading="lazy" decoding="async" fetchPriority="low" unoptimized />
        <Image className="home-catalog-parts home-catalog-parts--right" src="/images/home/catalog-parts-right-v1.webp" alt="" width={440} height={720} loading="lazy" decoding="async" fetchPriority="low" unoptimized />
        <Image className="home-catalog-parts home-catalog-parts--bottom" src="/images/home/catalog-parts-bottom-v1.webp" alt="" width={1000} height={200} loading="lazy" decoding="async" fetchPriority="low" unoptimized />
      </div>
      <div className="home-catalog-layout">
        <header className="home-catalog-intro">
          <HomeHeading id="home-catalog-links-title">
            Знайдіть потрібну <span>автозапчастину</span>
          </HomeHeading>
          <p className="home-description home-catalog-lead">
            <strong>Оригінали й аналоги для ремонту та ТО.</strong>{" "}
            Обирайте деталі за маркою, моделлю або категорією.
            Сумісність уточнюємо за VIN.
          </p>
          <div className="home-catalog-actions">
            <Link href="/katalog" prefetch={false} className="home-catalog-primary">
              Перейти до каталогу
              <span><ArrowRight size={17} aria-hidden="true" /></span>
            </Link>
            <Link href="/inform/delivery" prefetch={false} className="home-catalog-delivery">
              Самовивіз у Львові й доставка по Україні
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
        </header>
        <div className="home-catalog-directories">
          {CARDS.map(({ title, icon: Icon, allHref, allLabel, links, visible }) => (
            <nav key={title} aria-label={title} className="home-catalog-directory">
              <div className="home-catalog-directory-heading">
                <h3><span className="home-catalog-directory-icon"><Icon size={18} strokeWidth={1.9} aria-hidden="true" /></span>{title}</h3>
                <Link href={allHref} prefetch={false} className="home-catalog-all">
                  {allLabel}<ArrowRight size={15} aria-hidden="true" />
                </Link>
              </div>
              <CatalogLinkList links={links.slice(0, visible)} />
            </nav>
          ))}
        </div>
      </div>
    </section>
  );
}
