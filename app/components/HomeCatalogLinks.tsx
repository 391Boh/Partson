import Link from "next/link";
import { ArrowRight, CarFront, Car, Factory, Layers3, type LucideIcon } from "lucide-react";

import HomeHeading from "./HomeHeading";
import HomeGuideArt from "./HomeGuideArt";
import { buildAutoBrandPath, buildGroupPath, buildManufacturerPathFromLabel } from "app/lib/catalog-links";
import { CAR_BRANDS, GROUPS, PRODUCERS } from "app/lib/home-popular-links";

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
];

const DIRECTORIES: Array<{
  title: string;
  icon: LucideIcon;
  allHref: string;
  allLabel: string;
  compact?: boolean;
  links: Array<[string, string]>;
}> = [
  {
    title: "Групи запчастин",
    icon: Layers3,
    allHref: "/groups",
    allLabel: "Усі групи",
    links: GROUPS.slice(0, 10).map((label) => [buildGroupPath(label), label]),
  },
  {
    title: "Популярні моделі",
    icon: CarFront,
    allHref: "/auto",
    allLabel: "Вибрати авто",
    links: POPULAR_MODELS,
  },
  {
    title: "Марки авто",
    icon: Car,
    allHref: "/auto",
    allLabel: "Усі марки",
    compact: true,
    links: CAR_BRANDS.slice(0, 12).map(([name, label]) => [buildAutoBrandPath(name), label]),
  },
  {
    title: "Виробники",
    icon: Factory,
    allHref: "/manufacturers",
    allLabel: "Усі виробники",
    compact: true,
    links: PRODUCERS.map(([name, label]) => [buildManufacturerPathFromLabel(name), label]),
  },
];

export default function HomeCatalogLinks() {
  return (
    <section aria-labelledby="home-catalog-links-title" className="home-catalog-hub font-ui">
      <div className="page-shell-inline home-guide-layout">
        <header className="home-guide-intro home-catalog-intro">
          <HomeHeading id="home-catalog-links-title">
            Знайдіть потрібну <span>автозапчастину</span>
          </HomeHeading>
          <p>Порівняйте оригінали й аналоги за маркою авто, моделлю або групою запчастин. Кожне посилання веде в каталог із цінами та наявністю.</p>
          <Link href="/katalog" prefetch={false} className="home-guide-action">
            Перейти до каталогу <ArrowRight size={18} aria-hidden="true" />
          </Link>
          <Link href="/inform/delivery" prefetch={false} className="home-catalog-delivery">
            Самовивіз у Львові й доставка по Україні
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
          <HomeGuideArt subject="turbo" />
        </header>
        <div className="home-catalog-directories">
          {DIRECTORIES.map(({ title, icon: Icon, allHref, allLabel, links, compact }) => (
            <nav key={title} aria-label={title} className="home-catalog-directory">
              <div className="home-catalog-directory-heading">
                <h3><Icon size={20} strokeWidth={1.9} aria-hidden="true" />{title}</h3>
                <Link href={allHref} prefetch={false} className="home-catalog-all">
                  {allLabel} <ArrowRight size={15} aria-hidden="true" />
                </Link>
              </div>
              <ul className="home-catalog-link-list" data-compact={compact}>
                {links.map(([href, label]) => (
                  <li key={href}>
                    <Link href={href} prefetch={false}>{label}</Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </div>
    </section>
  );
}
