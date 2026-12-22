"use client";

import Image from "next/image";
import { useDeferredValue, useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";

import DirectorySearch from "app/components/DirectorySearch";
import type { CarBrand } from "app/components/carBrands";
import { formatCarBrandWithCyrillic } from "app/lib/car-brand-cyrillic";
import SmartLink from "app/components/SmartLink";
import DirectoryGrid from "app/components/DirectoryGrid";
import DirectoryPagination, { useDirectoryPagination } from "app/components/DirectoryPagination";
import { buildAutoBrandPath } from "app/lib/catalog-links";
import { pluralizeCarBrands as pluralizeBrands } from "app/lib/pluralize-uk";

interface AutoBrandsDirectoryClientProps {
  items: CarBrand[];
}

const normalize = (value: string | null | undefined) =>
  (value || "").replace(/\s+/g, " ").trim().toLowerCase();

const buildBrandHref = (name: string) => buildAutoBrandPath(name);

function AutoBrandCard({
  brand,
}: {
  brand: CarBrand;
}) {
  const brandHref = buildBrandHref(brand.name);

  return (
    <SmartLink
      href={brandHref}
      className="auto-brand-card"
      aria-label={`${brand.name} — моделі та запчастини`}
      itemScope
      itemType="https://schema.org/Brand"
      itemProp="item"
    >
      <meta itemProp="url" content={brandHref} />
      <span className="auto-brand-card__logo">
        <Image
          src={brand.logo}
          alt={`Логотип марки автомобіля ${brand.name}`}
          width={112}
          height={72}
          sizes="(max-width: 480px) 88px, 112px"
          quality={85}
          draggable={false}
          unoptimized={brand.logo.endsWith('.svg')}
        />
      </span>
      <span className="auto-brand-card__caption">
        <span itemProp="name">{brand.name}</span>
        <ArrowRight size={18} strokeWidth={2.2} aria-hidden="true" />
      </span>
    </SmartLink>
  );
}

export default function AutoBrandsDirectoryClient({
  items,
}: AutoBrandsDirectoryClientProps) {
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const normalizedQuery = normalize(deferredQuery);

  const deduplicatedItems = useMemo(() => {
    const byName = new Map<string, CarBrand>();

    for (const item of items) {
      const normalizedName = normalize(item.name);
      if (!normalizedName) continue;
      if (!byName.has(normalizedName)) {
        byName.set(normalizedName, item);
      }
    }

    return Array.from(byName.values()).sort((a, b) =>
      a.name.localeCompare(b.name, "uk")
    );
  }, [items]);

  const filteredItems = useMemo(
    () =>
      normalizedQuery
        ? deduplicatedItems.filter((item) =>
            normalize(formatCarBrandWithCyrillic(item.name)).includes(normalizedQuery)
          )
        : deduplicatedItems,
    [deduplicatedItems, normalizedQuery]
  );

  const pagination = useDirectoryPagination(filteredItems, normalizedQuery, 12);

  return (
    <section
      id="auto-brands-directory"
      className="relative pb-2 pt-0 sm:pb-3"
    >
      <div className="page-shell-inline">
        <div className="hub-list">
          <div className="hub-tools">
            <div className="hub-heading">
              <h2>Марки авто</h2>
              <span role="status">{filteredItems.length} {pluralizeBrands(filteredItems.length)}</span>
            </div>
            <DirectorySearch label="Пошук марки авто" placeholder="Назва марки, наприклад Audi" value={query} onChange={setQuery} />
          </div>

          <div className="hub-results">
            {filteredItems.length > 0 ? (
              <div itemScope itemType="https://schema.org/ItemList">
                <meta itemProp="numberOfItems" content={String(filteredItems.length)} />
                <DirectoryGrid
                  page={pagination.page} pageCount={pagination.pageCount} onPageChange={pagination.onPageChange}
                  ariaLabel="Марки автомобілів"
                >
                  {pagination.items.map((brand, index) => (
                    <div key={brand.id} className="directory-result" role="listitem" itemProp="itemListElement" itemScope itemType="https://schema.org/ListItem">
                      <meta itemProp="position" content={String(pagination.offset + index + 1)} />
                      <AutoBrandCard brand={brand} />
                    </div>
                  ))}
                </DirectoryGrid>
                <DirectoryPagination {...pagination} />
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-slate-300 bg-white/70 px-4 py-8 text-center text-sm text-slate-600">
                Марку не знайдено. Перевірте назву або очистіть пошук.
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
