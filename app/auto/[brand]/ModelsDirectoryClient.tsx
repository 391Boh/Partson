"use client";

import { memo, useDeferredValue, useEffect, useMemo, useState } from "react";
import { formatCarModelName } from "app/lib/catalog-label-format";
import { ArrowRight, Calendar, Car, ChevronDown, Search, X } from "lucide-react";

import DirectoryGrid from "app/components/DirectoryGrid";
import DirectoryPagination, { useDirectoryPagination } from "app/components/DirectoryPagination";
import SmartLink from "app/components/SmartLink";
import AutoModelImage, { type AutoModelImageData } from "app/components/AutoModelImage";
import { buildAutoModelPath, buildCatalogCarSearchPath } from "app/lib/catalog-links";
import type { RankedAutoModel } from "app/lib/auto-directory-data";
import { pluralizeModels, pluralizeProducts } from "app/lib/pluralize-uk";

interface ModelsDirectoryClientProps {
  brand: string;
  brandLogo?: string;
  models: RankedAutoModel[];
  /** Published model photos by exact 1C model name. */
  photos?: Record<string, AutoModelImageData>;
}

type SortMode = "popular" | "name" | "newest" | "oldest";
type YearRange = { yearFrom: number | null; yearTo: number | null };

const SORT_OPTIONS: Array<{ id: SortMode; label: string }> = [
  { id: "popular", label: "Популярні" },
  { id: "name", label: "За назвою" },
  { id: "newest", label: "Новіші" },
  { id: "oldest", label: "Старіші" },
];

// getauto only returns year fields for a {brand, model} pair, not for a
// whole-brand listing — years arrive progressively via /api/auto-model-years
// in chunks of this size so the list itself never waits on N 1C round-trips.
const YEAR_FETCH_CHUNK_SIZE = 24;

const normalize = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();

const formatYearRange = (model: RankedAutoModel) => {
  const { yearFrom, yearTo } = model;
  if (yearFrom && yearTo && yearFrom !== yearTo) return `${yearFrom}–${yearTo}`;
  if (yearFrom && yearTo) return `${yearFrom}`;
  if (yearFrom) return `з ${yearFrom}`;
  if (yearTo) return `до ${yearTo}`;
  return null;
};

// Sorting by "newest first" needs a single comparable number per model —
// prefer the end of the range (last year it was sold), fall back to start.
const sortWeight = (model: RankedAutoModel) => model.yearTo ?? model.yearFrom ?? -Infinity;

const chunkArray = <T,>(items: T[], size: number) => {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
};

const ModelLink = memo(function ModelLink({
  brand, model, photo, photoLayout, brandLogo,
}: {
  brand: string;
  model: RankedAutoModel;
  photoLayout: boolean;
  photo?: AutoModelImageData;
  brandLogo?: string;
}) {
  const years = formatYearRange(model);
  const count = model.productCount;
  return (
    <SmartLink href={buildAutoModelPath(brand, model.name)} className="make-link make-model">
      {photoLayout && (
        <AutoModelImage
          variant="card"
          photo={photo}
          sizes="(min-width: 1800px) 16vw, (min-width: 1024px) 23vw, (min-width: 768px) 31vw, 46vw"
          fallback={brandLogo ? (
            // eslint-disable-next-line @next/next/no-img-element -- local make logo for missing photos
            <img src={brandLogo} alt="" width={64} height={40} loading="lazy" decoding="async" />
          ) : <Car size={30} aria-hidden="true" />}
        />
      )}
      <span className="make-model-name">
        <span className="sr-only">Запчастини {brand} </span>{formatCarModelName(model.name)}
      </span>
      <ArrowRight className="make-arrow" size={19} aria-hidden="true" />
      {(years || count !== null) && (
        <span className="make-model-meta">
          {years && <span>{years}</span>}
          {count !== null && <span className="make-products">{count.toLocaleString("uk-UA")} {pluralizeProducts(count)}</span>}
        </span>
      )}
    </SmartLink>
  );
});

export default function ModelsDirectoryClient({ brand, brandLogo, models, photos }: ModelsDirectoryClientProps) {
  const photoLayout = Boolean(photos && Object.keys(photos).length > 0);
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("popular");
  // Year of manufacture: keeps the models built that year. Mirrored in the
  // URL (?year=) so a filtered list can be shared or reopened.
  const [year, setYear] = useState<number | null>(null);
  useEffect(() => {
    const value = Number(new URLSearchParams(window.location.search).get("year"));
    if (Number.isInteger(value) && value > 1900 && value <= 2100) setYear(value);
  }, []);
  const chooseYear = (value: number | null) => {
    setYear(value);
    const url = new URL(window.location.href);
    if (value) url.searchParams.set("year", String(value));
    else url.searchParams.delete("year");
    window.history.replaceState(window.history.state, "", url);
  };
  const [yearOverrides, setYearOverrides] = useState<Record<string, YearRange>>({});
  const [yearsLoading, setYearsLoading] = useState(false);
  const deferredQuery = useDeferredValue(query);
  const normalizedQuery = normalize(deferredQuery);

  // Fetch only missing years after the first render.
  useEffect(() => {
    let cancelled = false;
    setYearOverrides({});

    // Only models the server could not date: the page already carries the
    // years for the rest, and refetching them re-rendered the list nine times
    // during load (a ~2 s main-thread block on a mid-range phone).
    const names = models.filter((model) => !model.yearFrom && !model.yearTo).map((model) => model.name);
    if (!brand || names.length === 0) {
      setYearsLoading(false);
      return;
    }

    const chunks = chunkArray(names, YEAR_FETCH_CHUNK_SIZE);

    (async () => {
      setYearsLoading(true);
      for (const chunk of chunks) {
        if (cancelled) break;

        try {
          const response = await fetch("/api/auto-model-years", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ brand, models: chunk }),
          });
          if (!response.ok || cancelled) continue;

          const payload = (await response.json()) as { years?: Record<string, YearRange> };
          if (cancelled || !payload.years) continue;

          setYearOverrides((prev) => ({ ...prev, ...payload.years }));
        } catch {
          // Best-effort — a failed chunk just leaves those models without a year badge.
        }
      }
      if (!cancelled) setYearsLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [brand, models]);

  const modelsWithYears = useMemo(
    () =>
      models.map((model) => {
        const override = yearOverrides[model.name];
        return override ? { ...model, ...override } : model;
      }),
    [models, yearOverrides]
  );

  const filteredModels = useMemo(() => {
    const currentYear = new Date().getFullYear();
    return modelsWithYears.filter((model) => {
      if (normalizedQuery && !normalize(`${model.name} ${formatCarModelName(model.name)}`).includes(normalizedQuery)) return false;
      if (!year) return true;
      const from = model.yearFrom ?? model.yearTo;
      const to = model.yearTo ?? (model.yearFrom ? currentYear : null);
      return Boolean(from && to && from <= year && year <= to);
    });
  }, [modelsWithYears, normalizedQuery, year]);

  const sortedModels = useMemo(() => {
    // Filtering preserves the server order used by the HTML and ItemList.
    if (sortMode === "popular") return filteredModels;
    if (sortMode === "name") {
      return [...filteredModels].sort((a, b) =>
        a.name.localeCompare(b.name, "uk", { numeric: true, sensitivity: "base" })
      );
    }
    const direction = sortMode === "newest" ? -1 : 1;
    return [...filteredModels].sort((a, b) => {
      const left = sortWeight(a);
      const right = sortWeight(b);
      if (left === right) return 0;
      if (left === -Infinity || right === -Infinity) return left === -Infinity ? 1 : -1;
      return direction * (left - right);
    });
  }, [filteredModels, sortMode]);

  const pagination = useDirectoryPagination(sortedModels, `${brand}:${normalizedQuery}:${sortMode}:${year ?? ""}`, 12);
  const years = useMemo(() => {
    const bounds = modelsWithYears.flatMap(model => [model.yearFrom, model.yearTo])
      .filter((value): value is number => Boolean(value));
    if (!bounds.length) return [];
    const last = Math.max(new Date().getFullYear(), ...bounds);
    return Array.from({ length: last - Math.min(...bounds) + 1 }, (_, i) => last - i);
  }, [modelsWithYears]);
  const hasFilters = Boolean(normalizedQuery || year);

  return (
    <section id="auto-models-directory" className="page-shell-inline directory-collection make-directory" aria-labelledby="make-models-title">
      <div className="make-tools">
        <h2 id="make-models-title">Моделі {brand}</h2>
        <span role="status" className="make-total">
          {hasFilters ? `Знайдено ${filteredModels.length} із ${models.length}` : `${models.length} ${pluralizeModels(models.length)}`}
        </span>
        <div className="make-field make-search">
          <Search size={18} aria-hidden="true" />
          <input
            type="text" value={query} onChange={event => setQuery(event.target.value)}
            placeholder="Пошук моделі" aria-label="Пошук моделі"
          />
          {query && (
            <button type="button" onClick={() => setQuery("")} aria-label="Очистити пошук">
              <X size={17} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="make-field make-year">
          <Calendar size={17} aria-hidden="true" />
          <select value={year ?? ""} aria-label={`Рік випуску ${brand}`}
            onChange={event => chooseYear(event.target.value ? Number(event.target.value) : null)}>
            <option value="">{year ? "Усі роки" : "Рік випуску"}</option>
            {year && !years.includes(year) && <option value={year}>{year}</option>}
            {years.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
          {year ? (
            <button type="button" onClick={() => chooseYear(null)} aria-label="Скинути рік випуску">
              <X size={17} aria-hidden="true" />
            </button>
          ) : <ChevronDown size={16} aria-hidden="true" />}
        </div>
      </div>
      <div className="make-order" role="group" aria-label="Сортування моделей">
        {SORT_OPTIONS.map(({ id, label }) => (
          <button key={id} type="button" onClick={() => setSortMode(id)} aria-pressed={sortMode === id}
            title={id === "popular" ? "Спочатку моделі з найбільшою кількістю товарів" : undefined}>
            {label}
          </button>
        ))}
      </div>
      {yearsLoading && <p className="make-status" role="status">Завантажуємо роки випуску…</p>}
      {sortedModels.length > 0 ? (
        <>
          <DirectoryGrid
            page={pagination.page} pageCount={pagination.pageCount} onPageChange={pagination.onPageChange}
            ariaLabel={`Моделі ${brand}`}
          >
            {pagination.items.map(model => (
              <div key={model.name} className="directory-result" role="listitem">
                <ModelLink brand={brand} model={model} photoLayout={photoLayout} photo={photos?.[model.name]} brandLogo={brandLogo} />
              </div>
            ))}
          </DirectoryGrid>
          <DirectoryPagination {...pagination} />
        </>
      ) : year && yearsLoading ? null : hasFilters ? (
        <div className="make-empty">
          <p>Моделей {brand} за цими умовами не знайдено.</p>
          <button type="button" onClick={() => { setQuery(""); chooseYear(null); }}>Показати всі моделі</button>
        </div>
      ) : (
        <div className="make-empty">
          <p>Список моделей зараз недоступний.</p>
          <SmartLink href={buildCatalogCarSearchPath(brand)} prefetchOnIntent>Запчастини {brand} <ArrowRight size={16} aria-hidden="true" /></SmartLink>
        </div>
      )}
    </section>
  );
}
