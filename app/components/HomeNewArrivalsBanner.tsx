import Link from "next/link";
import type { CSSProperties } from "react";
import { ArrowRight, ArrowUpRight, Clock3 } from "lucide-react";
import FadeInOnLoad from "./FadeInOnLoad";
import HomeArrivalsBackdrop from "./HomeArrivalsBackdrop";
import { buildCatalogCategoryPath } from "app/lib/catalog-links";
import { HOME_ARRIVAL_IMAGES } from "app/generated/home-arrival-images";
import { HOME_ARRIVAL_CARDS } from "app/lib/home-arrivals";
import { VITOL_GROUPS, VITOL_GROUP_SECTION, type VitolGroup } from "app/lib/vitol-groups";

// Open, server-rendered category grid. Vector contours trace the original
// product silhouettes without changing their catalog photographs.
const groupHref = (group: VitolGroup) =>
  buildCatalogCategoryPath(VITOL_GROUP_SECTION[group], group, { expandHierarchy: true });

export default function HomeNewArrivalsBanner() {
  return (
    <section aria-labelledby="home-arrivals-title" className="home-arrivals-banner font-ui">
      <HomeArrivalsBackdrop />

      <div className="home-arrivals-shell">
        <header className="home-arrivals-header">
          <div className="home-arrivals-intro">
            <h2 id="home-arrivals-title" className="home-arrivals-title home-heading-contour">
              Нові <span>надходження</span>
            </h2>
            <p className="home-arrivals-lead">Аксесуари, автохімія та інструмент</p>
            <p className="home-arrivals-description">
              Понад <strong>4&nbsp;300 товарів</strong> для авто й гаража
              <span aria-hidden="true" className="home-arrivals-fact-divider">·</span>
              <span><strong>{VITOL_GROUPS.length}</strong> нові групи</span>
            </p>
          </div>
          <Link href="/nove-nadkhodzhennya" prefetch={false} className="home-arrivals-all">
            Нові групи товарів
            <span><ArrowRight size={18} aria-hidden="true" /></span>
          </Link>
        </header>
      </div>

      <div className="home-arrivals-shell">
        <ul id="home-arrivals-groups" aria-label="Групи нового надходження" className="home-arrivals-grid">
          {HOME_ARRIVAL_CARDS.map((card) => (
            <li key={card.group} className="home-arrivals-item">
              <Link href={groupHref(card.group)} prefetch={false} className="home-arrivals-card" aria-label={`Переглянути товари: ${card.group}`}>
                <span
                  className="home-arrivals-visual"
                  style={{ "--arrival-outline": `url("${HOME_ARRIVAL_IMAGES[card.code].src.replace(/\.webp$/, ".outline.svg")}")` } as CSSProperties}
                >
                  <FadeInOnLoad>
                    {/* eslint-disable-next-line @next/next/no-img-element -- pre-sized static catalog WebP */}
                    <img
                      src={HOME_ARRIVAL_IMAGES[card.code].src}
                      alt=""
                      width={224}
                      height={224}
                      loading="lazy"
                      decoding="async"
                      fetchPriority="low"
                      draggable={false}
                    />
                  </FadeInOnLoad>
                </span>
                <span className="home-arrivals-card-copy">
                  <span className="home-arrivals-card-heading">
                    <span>{card.group}</span>
                    <ArrowUpRight size={19} aria-hidden="true" />
                  </span>
                  <span className="home-arrivals-card-description">{card.about}</span>
                  <span className="home-arrivals-brands">{card.brands}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>

      <div className="home-arrivals-shell">
        <p className="home-arrivals-order-note">
          <Clock3 size={16} aria-hidden="true" />
          <span><strong>Товари під замовлення.</strong> Строк уточнить менеджер.</span>
        </p>
      </div>
    </section>
  );
}
