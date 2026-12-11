import { ArrowRight } from "lucide-react";

import CatalogPrefetchLink from "app/components/CatalogPrefetchLink";
import GroupCatalogCards, { type GroupCatalogCardItem } from "app/components/GroupCatalogCards";
import { pluralizeUk } from "app/lib/pluralize-uk";

// Product grid of a group page (/groups/…/…): photo, maker and article,
// name, availability and price, rendered on the server so the photos start
// loading with the HTML and the list costs no client batching. Each card is
// laid out off-screen only when scrolled to (content-visibility). The cards
// are the catalog's own ProductCard (GroupCatalogCards).
export type GroupGridItem = GroupCatalogCardItem;


export default function GroupProductGrid({
  items,
  total,
  inStock,
  label,
  catalogHref,
  euroRate,
}: {
  items: GroupGridItem[];
  total: number;
  inStock: number;
  label: string;
  catalogHref: string;
  euroRate: number | null;
}) {
  if (items.length === 0) return null;

  return (
    <section className="group-products" aria-labelledby="group-products-title">
      <header className="group-products-head">
        <div className="min-w-0">
          <p className="directory-kicker text-[11px] uppercase text-teal-800">Товари категорії</p>
          <h2 id="group-products-title" className="directory-heading mt-1 text-xl text-slate-900 sm:text-2xl">
            {label}
          </h2>
          <p className="group-products-stats">
            <span>
              <strong>{total.toLocaleString("uk-UA")}</strong> {pluralizeUk(total, "товар", "товари", "товарів")}
            </span>
            {inStock > 0 ? (
              <span className="group-products-stats-stock">
                <span aria-hidden className="group-products-dot" />
                <strong>{inStock.toLocaleString("uk-UA")}</strong> в наявності у Львові
              </span>
            ) : null}
          </p>
        </div>
        <CatalogPrefetchLink href={catalogHref} className="group-products-catalog">
          Фільтри й сортування
          <ArrowRight aria-hidden className="h-4 w-4" />
        </CatalogPrefetchLink>
      </header>

      <div className="group-products-grid">
        <GroupCatalogCards items={items} euroRate={euroRate} listName={`Товари групи ${label}`} />
      </div>
      {total > items.length ? (
        <div className="group-products-more">
          <CatalogPrefetchLink href={catalogHref} className="group-products-more-link">
            Усі {total.toLocaleString("uk-UA")} {pluralizeUk(total, "товар", "товари", "товарів")} у каталозі
            <ArrowRight aria-hidden className="h-4 w-4" />
          </CatalogPrefetchLink>
        </div>
      ) : null}
    </section>
  );
}
