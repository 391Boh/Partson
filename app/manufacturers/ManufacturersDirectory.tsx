"use client";

import Image from "next/image";
import {
  memo,
  useDeferredValue,
  useMemo,
  useState,
} from "react";
import { ArrowRight, Package } from "lucide-react";

import DirectorySearch from "app/components/DirectorySearch";
import SmartLink from "app/components/SmartLink";
import { uniqueDirectoryItems } from "app/lib/directory-items";
import DirectoryGrid from "app/components/DirectoryGrid";
import DirectoryPagination, { useDirectoryPagination } from "app/components/DirectoryPagination";
import { buildManufacturerPath } from "app/lib/catalog-links";
import { pluralizeUk as pluralize } from "app/lib/pluralize-uk";

type ManufacturerItem = {
  label: string;
  slug: string;
  initials: string;
  description: string | null;
  logoPath: string | null;
  productCount: number;
};

interface ManufacturersDirectoryProps {
  items: ManufacturerItem[];
  hasIndexedCounts: boolean;
}

type ManufacturerCardProps = {
  item: ManufacturerItem;
  showCounts: boolean;
  priorityLogo?: boolean;
};

const collapseWhitespace = (value: string) => value.replace(/\s+/g, " ").trim();

const normalize = (value: string) => collapseWhitespace(value).toLowerCase();

const displayLabel = (name: string) => /^no[ _-]*brand$/iu.test(name) ? "Без бренду" : name;

const compareLabels = (a: string, b: string) => a.localeCompare(b, "uk", { sensitivity: "base" });

// Digits and symbols share one "0–9" bucket so the letter row stays short.
const firstLetterOf = (label: string) => {
  const first = collapseWhitespace(displayLabel(label)).charAt(0).toLocaleUpperCase("uk");
  return /\p{L}/u.test(first) ? first : "0–9";
};

const formatDirectoryCount = (value: number, fallback: string) =>
  value > 0 ? value.toLocaleString("uk-UA") : fallback;

const ManufacturerCard = memo(function ManufacturerCard({
  item,
  showCounts,
  priorityLogo = false,
}: ManufacturerCardProps) {
  const manufacturerHref = buildManufacturerPath(item.slug);
  const label = displayLabel(item.label);
  const countFallback = showCounts ? "0" : "—";

  return (
    <SmartLink
      href={manufacturerHref}
      className="dcard dcard--brand"
      itemScope
      itemType="https://schema.org/Brand"
      itemProp="item"
    >
      <meta itemProp="url" content={manufacturerHref} />
      {item.logoPath ? <meta itemProp="logo" content={item.logoPath} /> : null}

      <span className="dcard__media dcard__media--logo">
        {item.logoPath ? (
          <Image
            src={item.logoPath}
            alt={`Логотип виробника автозапчастин ${item.label}`}
            width={112}
            height={64}
            sizes="64px"
            quality={85}
            priority={priorityLogo}
            loading={priorityLogo ? undefined : "lazy"}
            unoptimized={item.logoPath.endsWith(".svg")}
          />
        ) : (
          <span className="dcard__initials" aria-hidden>{label === "Без бренду" ? <Package size={28} /> : item.initials}</span>
        )}
      </span>
      <span className="dcard__body">
        <span itemProp="name" title={label} className="dcard__title">{label}</span>
        <span className="dcard__meta">
          <b>{formatDirectoryCount(item.productCount, countFallback)}</b>{" "}
          {pluralize(item.productCount, "товар", "товари", "товарів")}
        </span>
      </span>
      <span className="dcard__go" aria-hidden="true">
        <ArrowRight size={17} strokeWidth={2.4} />
      </span>
    </SmartLink>
  );
});

export default function ManufacturersDirectory({
  items,
  hasIndexedCounts,
}: ManufacturersDirectoryProps) {
  const [query, setQuery] = useState("");
  const [letter, setLetter] = useState<string | null>(null);
  const [sort, setSort] = useState<"alpha" | "popular">("popular");
  const deferredQuery = useDeferredValue(query);
  const normalizedQuery = normalize(deferredQuery);
  const directoryItems = useMemo(() => uniqueDirectoryItems(items, item => item.slug), [items]);

  const letters = useMemo(
    () => [...new Set(directoryItems.map((item) => firstLetterOf(item.label)))].sort(compareLabels),
    [directoryItems]
  );
  const activeLetter = letter && letters.includes(letter) ? letter : null;

  const filteredItems = useMemo(() => {
    const matches = directoryItems.filter((item) => {
      if (activeLetter && firstLetterOf(item.label) !== activeLetter) return false;
      if (!normalizedQuery) return true;
      return normalize(`${displayLabel(item.label)} ${item.label} ${item.description ?? ""}`).includes(normalizedQuery);
    });
    return sort === "popular"
      ? [...matches].sort((a, b) => b.productCount - a.productCount || compareLabels(displayLabel(a.label), displayLabel(b.label)))
      : [...matches].sort((a, b) => compareLabels(displayLabel(a.label), displayLabel(b.label)));
  }, [activeLetter, directoryItems, normalizedQuery, sort]);
  const resultCount = filteredItems.length;
  const pagination = useDirectoryPagination(
    filteredItems,
    `${normalizedQuery}|${activeLetter ?? ""}|${sort}`,
    12
  );

  return (
    <section
      className="relative pb-2 pt-0.5 sm:pb-3"
    >
      <div className="page-shell-inline">
        <div id="manufacturers-directory" className="hub-list">
          <div className="hub-tools">
            <div className="hub-heading">
              <h2>Бренди</h2>
              <span role="status">{resultCount} {pluralize(resultCount, "виробник", "виробники", "виробників")}</span>
            </div>
            <DirectorySearch
              label="Пошук виробника"
              placeholder="Назва бренду, наприклад Bosch"
              value={query}
              onChange={setQuery}
            />
          </div>

          {directoryItems.length > 12 ? (
            <div className="mfr-dir-tools">
              <div className="mfr-dir-sort" role="group" aria-label="Сортування виробників">
                {([["popular", "Більше товарів"], ["alpha", "За назвою"]] as const).map(([value, text]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={sort === value}
                    onClick={() => setSort(value)}
                  >
                    {text}
                  </button>
                ))}
              </div>
              <div className="mfr-dir-letters" role="group" aria-label="Перша літера назви виробника">
                <button type="button" aria-pressed={!activeLetter} onClick={() => setLetter(null)}>
                  Усі
                </button>
                {letters.map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={activeLetter === value}
                    onClick={() => setLetter(activeLetter === value ? null : value)}
                  >
                    {value}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="hub-results">
            {filteredItems.length > 0 ? (
              <div itemScope itemType="https://schema.org/ItemList">
                <meta itemProp="numberOfItems" content={String(filteredItems.length)} />
                <DirectoryGrid
                  page={pagination.page} pageCount={pagination.pageCount} onPageChange={pagination.onPageChange}
                  ariaLabel="Виробники автозапчастин"
                >
                  {pagination.items.map((item, index) => (
                    <div key={item.slug} className="directory-result" role="listitem" itemProp="itemListElement" itemScope itemType="https://schema.org/ListItem">
                      <meta itemProp="position" content={String(pagination.offset + index + 1)} />
                      <ManufacturerCard
                        item={item}
                        showCounts={hasIndexedCounts}
                        priorityLogo={index < 3}
                      />
                    </div>
                  ))}
                </DirectoryGrid>
                <DirectoryPagination {...pagination} />
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-slate-300 bg-white/70 px-4 py-8 text-center text-sm text-slate-600" role="status">
                <p>За цим запитом виробників не знайдено.</p>
                <button
                  type="button"
                  onClick={() => { setQuery(""); setLetter(null); }}
                  className="mt-3 inline-flex min-h-11 items-center rounded-xl border border-slate-200 bg-white px-4 font-semibold text-teal-800 hover:bg-slate-50"
                >
                  Показати всіх виробників
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
