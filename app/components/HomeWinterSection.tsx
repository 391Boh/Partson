import Link from "next/link";
import type { CSSProperties } from "react";
import Image from "next/image";
import { ArrowRight, ArrowUpRight, ChevronRight, Clock3, Snowflake } from "lucide-react";
import HomeSeasonTabs from "./HomeSeasonTabs";
import HomeWinterBackdrop from "./HomeWinterBackdrop";
import { buildCatalogCategoryPath } from "app/lib/catalog-links";
import { HOME_ARRIVAL_IMAGES } from "app/generated/home-arrival-images";
import { HOME_WINTER_IMAGES } from "app/generated/home-winter-images";
import { HOME_ARRIVAL_CARDS } from "app/lib/home-arrivals";
import { HOME_WINTER_CARDS, HOME_WINTER_LINKS } from "app/lib/home-winter";
import { VITOL_GROUPS, VITOL_GROUP_SECTION, type VitolGroup } from "app/lib/vitol-groups";

const arrivalHref = (group: VitolGroup) =>
  buildCatalogCategoryPath(VITOL_GROUP_SECTION[group], group, { expandHierarchy: true });

type SeasonCard = { key: string; href: string; title: string; about: string; src: string; outline: string; label?: string };

// One row of open product cards: cut-out photo on the gradient, traced
// silhouette contour on hover (scripts/generate-home-winter-cutouts.ts).
function SeasonGrid({ cards, label }: { cards: SeasonCard[]; label: string }) {
  return (
    <ul aria-label={label} className="home-season-grid">
      {cards.map((card, index) => (
        <li key={card.key} style={{ "--i": index } as CSSProperties}>
          <Link href={card.href} prefetch={false} className="home-winter-card" aria-label={card.label}>
            <span className="home-winter-visual" style={{ "--winter-outline": `url("${card.outline}")` } as CSSProperties}>
              <Image src={card.src} alt="" width={240} height={240}
                sizes="(max-width: 767px) 132px, (max-width: 1199px) 140px, 150px"
                quality={75} loading="lazy" fetchPriority="low" draggable={false} />
            </span>
            <span className="home-winter-card-copy">
              <span className="home-winter-card-title">
                <span>{card.title}</span>
                <ArrowUpRight size={16} aria-hidden="true" />
              </span>
              <span className="home-winter-card-about">{card.about}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function SeasonHead({ title, accent, lead, cta }: { title: string; accent: string; lead: string; cta?: { href: string; label: string } }) {
  return (
    <div className="home-season-head">
      <div>
        <h3 className="home-winter-title">{title} <span>{accent}</span></h3>
        <p className="home-winter-lead">{lead}</p>
      </div>
      {cta ? (
        <Link href={cta.href} prefetch={false} className="home-winter-cta">
          {cta.label}
          <span><ArrowRight size={18} aria-hidden="true" /></span>
        </Link>
      ) : null}
    </div>
  );
}

// Seasonal block, winter months: a "Готуємо до зими" tab (default) and a
// "Нові надходження" tab. Off-season the page renders HomeNewArrivalsBanner.
export default function HomeWinterSection() {
  const winterCards: SeasonCard[] = HOME_WINTER_CARDS.flatMap((card) => {
    const image = HOME_WINTER_IMAGES[card.code];
    return image ? [{
      key: card.title, href: card.href, title: card.title, about: card.about,
      src: image.src.replace(/\.webp$/, ".cut.webp"), outline: image.src.replace(/\.webp$/, ".outline.svg"),
    }] : [];
  });
  const arrivalCards: SeasonCard[] = HOME_ARRIVAL_CARDS.map((card) => {
    const src = HOME_ARRIVAL_IMAGES[card.code].src;
    return {
      key: card.group, href: arrivalHref(card.group), title: card.group, about: card.brands,
      src: src.replace(/\.webp$/, ".cut.webp"), outline: src.replace(/\.webp$/, ".frost-outline.svg"),
      label: `Переглянути товари: ${card.group}`,
    };
  });

  return (
    <section aria-labelledby="home-winter-title" className="home-winter font-ui">
      <HomeWinterBackdrop />

      <div className="home-winter-shell">
        <h2 id="home-winter-title" className="home-winter-eyebrow uppercase">Сезонний товар</h2>
        <HomeSeasonTabs
          tabs={[
            {
              id: "winter",
              label: "Готуємо до зими",
              icon: "snow",
              panel: (
                <>
                  <SeasonHead
                    title="Готуємо авто"
                    accent="до зими"
                    lead="Ланцюги, акумулятори, зимовий омивач і все, щоб завестися в мороз та доїхати по снігу."
                  />
                  <SeasonGrid cards={winterCards} label="Зимові товари" />
                  <nav aria-labelledby="home-winter-more" className="home-winter-links">
                    <p id="home-winter-more" className="home-winter-links-label">
                      <Snowflake size={16} aria-hidden="true" />
                      Ще для зими
                    </p>
                    <ul>
                      {HOME_WINTER_LINKS.map((link) => (
                        <li key={link.label}>
                          <Link href={link.href} prefetch={false}>
                            <span>{link.label}</span>
                            <ChevronRight size={16} aria-hidden="true" />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </nav>
                </>
              ),
            },
            {
              id: "arrivals",
              label: "Нові надходження",
              icon: "spark",
              panel: (
                <>
                  <SeasonHead
                    title="Нові"
                    accent="надходження"
                    lead={`Аксесуари, автохімія та інструмент: понад 4\u00a0300 товарів у ${VITOL_GROUPS.length} нових групах.`}
                    cta={{ href: "/nove-nadkhodzhennya", label: "Усі нові групи" }}
                  />
                  <SeasonGrid cards={arrivalCards} label="Групи нового надходження" />
                  <p className="home-winter-order-note">
                    <Clock3 size={15} aria-hidden="true" />
                    <span><strong>Товари під замовлення.</strong> Строк уточнить менеджер.</span>
                  </p>
                </>
              ),
            },
          ]}
        />
      </div>
    </section>
  );
}
