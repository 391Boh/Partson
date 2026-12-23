"use client";

import { useState, useEffect, useRef, useId } from "react";
import { useRouter } from "next/navigation";
import SmartLink from "app/components/SmartLink";
import ProductCardImage from "app/components/ProductCardImage";
import {
  Search, Clock, X, ChevronRight, CarFront,
  PackageCheck, SlidersHorizontal, ChevronDown, LayoutGrid, Factory,
} from "lucide-react";
import {
  safeGetStorageItem,
  safeRemoveStorageItem,
  safeSetStorageItem,
} from "app/lib/safe-storage";
import { loadEuroRate, readCachedEuroRate } from "app/lib/euro-rate-client";
import { prefetchCatalogListing } from "app/lib/catalog-page-prefetch";
import { buildProductPath } from "app/lib/product-url";
import { findPartnerPromo, usePartnerPromos } from "app/lib/partner-promos-client";
import { hasArticleSlash, normalizeSearchQuery, suggestionDisplayName } from "app/lib/catalog-search";
import { pluralizeProducts } from "app/lib/pluralize-uk";
import {
  pushAnalyticsEvent,
  pushEcommerceEvent,
  sanitizeAnalyticsSearchTerm,
} from "app/lib/gtm";

interface SearchBarProps {
  mobileDialog?: boolean;
  onSearch: (
    searchQuery: string,
    filterBy: "all" | "article" | "name" | "code" | "producer" | "description"
  ) => void;
}

type SuggestionProduct = {
  code: string;
  article: string;
  name: string;
  producer: string;
  quantity: number;
  priceEuro?: number | null;
  hasPhoto?: boolean;
  /** Public promo teaser from the server (never the amount). */
  hasPromo?: boolean;
  promoPercent?: number | null;
};

type SuggestionFacet = { label: string; count: number; href: string };
type SuggestionFacets = { categories: SuggestionFacet[]; producers: SuggestionFacet[] };

type SuggestionResult = {
  items: SuggestionProduct[];
  totalCount: number | null;
  correctedQuery?: string;
  hasMore: boolean;
  nextCursor: string;
  facets: SuggestionFacets | null;
};

const MAX_HISTORY          = 8;
// Suggestions have their own relevance order; catalog prefetch starts on submit.
const SEARCH_PAGE_SIZE = 16;
const SUGGESTION_MIN_CHARS = 2;
const DEBOUNCE_MS          = 80;

type SearchFilter = "all" | "article" | "name" | "code" | "producer" | "description";

const FILTER_ITEMS: { value: SearchFilter; label: string }[] = [
  { value: "all",         label: "Всі" },
  { value: "article",     label: "Артикул" },
  { value: "name",        label: "Назва" },
  { value: "code",        label: "Код" },
  { value: "producer",    label: "Виробник" },
  { value: "description", label: "Опис" },
];

// ── module-level suggestion cache ──────────────────────────────────────────
const CACHE_MAX   = 60;
// An admin edit already force-clears this via the "partson:catalog-invalidated"
// listener below, so this TTL only matters when nothing changed — safe to
// keep well past the old 15s to cut repeat lookups (retype after backspace).
const CACHE_TTL   = 60_000;
const sCache      = new Map<string, SuggestionResult>();
const sCacheTimes = new Map<string, number>();
const pendingSuggestions = new Map<string, { controller: AbortController; promise: Promise<SuggestionResult> }>();


const normalizeSearchKey = (value: string) =>
  value.replace(/\s+/g, " ").trim().toLocaleLowerCase("uk-UA");
const ck  = (q: string, f: SearchFilter) => `${f}:${normalizeSearchKey(q)}`;
const cGet = (key: string): SuggestionResult | null => {
  const t = sCacheTimes.get(key);
  if (!t || Date.now() - t > CACHE_TTL) return null;
  return sCache.get(key) ?? null;
};
const cSet = (key: string, val: SuggestionResult) => {
  if (sCache.size >= CACHE_MAX) {
    const oldest = [...sCacheTimes.entries()].sort((a, b) => a[1] - b[1])[0]?.[0];
    if (oldest) { sCache.delete(oldest); sCacheTimes.delete(oldest); }
  }
  sCache.set(key, val);
  sCacheTimes.set(key, Date.now());
};

// ── helpers ─────────────────────────────────────────────────────────────────
// The rate comes from the shared cache the catalog fills ({ rate, t }). This
// used to read a `v` field that was never written, so suggestions always
// priced at a hard-coded 50 UAH/EUR — below the catalog price for the same
// item. Until the real rate is known, show no price rather than a wrong one.
const formatUAH = (eur: number | null | undefined, rate: number | null): string | null => {
  if (rate == null) return null;
  if (typeof eur !== "number" || !Number.isFinite(eur) || eur <= 0) return null;
  return Math.round(eur * rate).toLocaleString("uk-UA") + " ₴";
};

const fetchSuggestions = async (
  query: string, filter: SearchFilter, signal: AbortSignal, cursor = ""
): Promise<SuggestionResult> => {
  const request = fetch("/api/catalog-page", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ searchQuery: query, searchFilter: filter, page: 1, limit: SEARCH_PAGE_SIZE, purpose: "suggestions", ...(cursor ? { cursor } : {}) }),
    signal,
    cache: "no-store",
  }).then(async (res) => {
    const data = await res.json() as {
      items?: SuggestionProduct[]; totalCount?: number | null; correctedQuery?: string;
      hasMore?: boolean; nextCursor?: string; facets?: SuggestionFacets;
      serviceUnavailable?: boolean; message?: string;
    };
    if (signal.aborted) throw new DOMException("Search cancelled", "AbortError");
    if (!res.ok || data.serviceUnavailable || !Array.isArray(data.items)) {
      throw new Error("Пошук тимчасово недоступний. Спробуйте ще раз.");
    }
    return {
      items: data.items,
      hasMore: data.hasMore === true && typeof data.nextCursor === "string" && !!data.nextCursor,
      nextCursor: typeof data.nextCursor === "string" ? data.nextCursor : "",
      correctedQuery: data.correctedQuery,
      facets: data.facets && (data.facets.categories?.length || data.facets.producers?.length) ? data.facets : null,
      totalCount:
        typeof data.totalCount === "number" && Number.isFinite(data.totalCount)
          ? Math.max(0, data.totalCount)
          : null,
    };
  });
  return request;
};

// Keep a bounded number of started lookups alive: returning to a prefix or
// reopening the search can reuse its result instead of querying 1C again.
const requestSuggestions = (query: string, filter: SearchFilter) => {
  const key = ck(query, filter);
  const pending = pendingSuggestions.get(key);
  if (pending) return pending.promise;
  if (pendingSuggestions.size >= 4) {
    const oldest = pendingSuggestions.entries().next().value;
    if (oldest) { oldest[1].controller.abort(); pendingSuggestions.delete(oldest[0]); }
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  const entry = {
    controller,
    promise: fetchSuggestions(query, filter, controller.signal).then((result) => {
      // Invalidation must also prevent an older response from refilling cache.
      if (pendingSuggestions.get(key) === entry) cSet(key, result);
      return result;
    }).finally(() => {
      clearTimeout(timeout);
      if (pendingSuggestions.get(key) === entry) pendingSuggestions.delete(key);
    }),
  };
  pendingSuggestions.set(key, entry);
  return entry.promise;
};

// ── SuggestionImage ─────────────────────────────────────────────────────────
const SuggestionImage: React.FC<{ code: string; article: string; name: string; hasPhoto?: boolean }> = ({
  code, article, name, hasPhoto,
}) => {
  return (
    <div className="relative h-full w-full overflow-hidden rounded-xl border border-white/12 bg-white/[0.94] shadow-[0_5px_14px_rgba(2,6,23,0.24),inset_0_1px_0_rgba(255,255,255,0.85)]">
      <ProductCardImage
        productCode={code}
        articleHint={article}
        hasKnownPhoto={hasPhoto !== false}
        alt={name}
        sizes="(max-width: 640px) 48px, 56px"
        className="!rounded-none !bg-transparent [&_img]:p-1"
      />
    </div>
  );
};

// ── SearchBar ───────────────────────────────────────────────────────────────
const SearchBar: React.FC<SearchBarProps> = ({ onSearch, mobileDialog = false }) => {
  const [query,      setQuery]      = useState("");
  const [isComposing, setIsComposing] = useState(false);
  const [filter,     setFilter]     = useState<SearchFilter>("all");
  const [history,    setHistory]    = useState<string[]>([]);
  const [dropdown,   setDropdown]   = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);

  const [suggestions, setSuggestions] = useState<SuggestionProduct[]>([]);
  // Partner promo prices for the dropdown: loaded only once it has results.
  const partnerPromos = usePartnerPromos(suggestions.length > 0);
  const [totalCount,  setTotalCount]  = useState<number | null>(null);
  const [loading,     setLoading]     = useState(false);
  const [nextCursor, setNextCursor] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const moreRequestRef = useRef<AbortController | null>(null);
  const [fallback,    setFallback]    = useState<string | null>(null);
  const [facets,      setFacets]      = useState<SuggestionFacets | null>(null);
  const [euroRate,    setEuroRate]    = useState<number | null>(null);

  const [searchError, setSearchError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);
  const listId = useId();
  const wrapperRef  = useRef<HTMLDivElement>(null);
  const inputRef    = useRef<HTMLInputElement>(null);
  const previousSearchRef = useRef({ query: "", filter: "all" as SearchFilter });
  const router = useRouter();

  // History is local; do not request the exchange rate until search is used.
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = safeGetStorageItem(window.localStorage, "searchHistory");
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) { safeRemoveStorageItem(window.localStorage, "searchHistory"); return; }
      setHistory(
        parsed.filter((x): x is string => typeof x === "string")
              .map(x => x.trim()).filter(Boolean).slice(0, MAX_HISTORY)
      );
    } catch { safeRemoveStorageItem(window.localStorage, "searchHistory"); }
  }, []);

  useEffect(() => {
    if (!dropdown || isComposing || normalizeSearchQuery(query).length < SUGGESTION_MIN_CHARS) return;
    let current = true;
    const cachedRate = readCachedEuroRate();
    setEuroRate(cachedRate);
    if (cachedRate == null) {
      void loadEuroRate().then((rate) => { if (current) setEuroRate(rate); });
    }
    return () => { current = false; };
  }, [dropdown, query, retry, isComposing]);

  useEffect(() => {
    const invalidate = () => {
      sCache.clear();
      sCacheTimes.clear();
      pendingSuggestions.forEach(({ controller }) => controller.abort());
      pendingSuggestions.clear();
      moreRequestRef.current?.abort();
      moreRequestRef.current = null;
      setRetry((value) => value + 1);
    };
    window.addEventListener("partson:catalog-invalidated", invalidate);
    return () => window.removeEventListener("partson:catalog-invalidated", invalidate);
  }, []);

  useEffect(() => {
    if (mobileDialog) inputRef.current?.focus({ preventScroll: true });
  }, [mobileDialog]);

  // close on outside click
  useEffect(() => {
    const handle = (e: MouseEvent) => {
      if (!wrapperRef.current?.contains(e.target as Node)) {
        setDropdown(false);
        setFilterOpen(false);
      }
    };
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, []);

  // Only the current input may display a response, even when lookups are shared.
  useEffect(() => {
    let current = true;
    moreRequestRef.current?.abort();
    moreRequestRef.current = null;
    setLoadingMore(false);
    setMoreError(null);
    setNextCursor("");
    const trimmed = normalizeSearchQuery(query);
    const previous = previousSearchRef.current;
    previousSearchRef.current = { query: trimmed, filter };
    setActiveIndex(-1);
    setSearchError(null);
    setSuggestions([]);
    setTotalCount(null);
    setFallback(null);
    setFacets(null);
    if (!dropdown || isComposing || trimmed.length < SUGGESTION_MIN_CHARS) {
      setLoading(false);
      return;
    }
    const key = ck(trimmed, filter);
    const apply = (result: SuggestionResult) => {
      setSuggestions(result.items);
      setNextCursor(result.hasMore ? result.nextCursor : "");
      setTotalCount(result.totalCount);
      setFallback(result.correctedQuery || null);
      setFacets(result.facets);
      setLoading(false);
    };
    const cached = cGet(key);
    if (cached) { apply(cached); return; }
    setLoading(true);
    const timer = setTimeout(() => {
      requestSuggestions(trimmed, filter).then((result) => {
        if (current) apply(result);
      }).catch(() => {
        if (current) {
          setSearchError("Пошук тимчасово недоступний. Спробуйте ще раз.");
          setLoading(false);
        }
      });
    }, pendingSuggestions.has(key) || previous.filter !== filter ||
      Math.abs(trimmed.length - previous.query.length) > 1 ? 0 : DEBOUNCE_MS);
    return () => { current = false; clearTimeout(timer); moreRequestRef.current?.abort(); };
  }, [query, filter, dropdown, retry, isComposing]);

  const loadMoreSuggestions = async () => {
    if (!nextCursor || loading || moreRequestRef.current) return;
    const controller = new AbortController();
    moreRequestRef.current = controller;
    setLoadingMore(true);
    setMoreError(null);
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const result = await fetchSuggestions(normalizeSearchQuery(query), filter, controller.signal, nextCursor);
      if (controller.signal.aborted || moreRequestRef.current !== controller) return;
      if (result.hasMore && result.nextCursor === nextCursor) throw new Error("Search cursor did not advance");
      setSuggestions((current) => {
        const seen = new Set(current.map((item) => item.code));
        const additions = result.items.filter((item) => {
          if (seen.has(item.code)) return false;
          seen.add(item.code);
          return true;
        });
        return [...current, ...additions];
      });
      setNextCursor(result.hasMore ? result.nextCursor : "");
    } catch {
      if (moreRequestRef.current === controller) setMoreError("Не вдалося завантажити наступні товари. Спробуйте ще раз.");
    } finally {
      clearTimeout(timeout);
      if (moreRequestRef.current === controller) {
        moreRequestRef.current = null;
        setLoadingMore(false);
      }
    }
  };

  const saveHistory = (q: string) => {
    const next = [q, ...history.filter(h => h !== q)].slice(0, MAX_HISTORY);
    setHistory(next);
    if (typeof window !== "undefined")
      safeSetStorageItem(window.localStorage, "searchHistory", JSON.stringify(next));
  };

  const doSearch = (overrideQuery?: string) => {
    const raw = overrideQuery ?? query;
    const sanitized = normalizeSearchQuery(raw);
    if (!sanitized) return;
    const ef = filter;
    const analyticsSearchTerm = sanitizeAnalyticsSearchTerm(sanitized);
    if (analyticsSearchTerm) {
      pushAnalyticsEvent("search", {
        search_term: analyticsSearchTerm,
        search_filter: ef,
        search_source: "header",
      });
    }
    const href = `/katalog?search=${encodeURIComponent(sanitized)}&filter=${ef}&reset=search`;
    // Start the actual catalog page in parallel with its route/chunk loading.
    // useCatalogData joins this same request; ranked suggestions cannot seed it.
    void prefetchCatalogListing(href);
    router.push(href);
    onSearch(sanitized, ef);
    saveHistory(raw.trim() || sanitized);
    setQuery(""); setDropdown(false); setFallback(null);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault(); setDropdown(false); setFilterOpen(false); setActiveIndex(-1);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); setDropdown(true);
      if (suggestions.length) {
        const next = e.key === "ArrowDown"
          ? (activeIndex + 1) % suggestions.length
          : (activeIndex <= 0 ? suggestions.length : activeIndex) - 1;
        setActiveIndex(next);
        document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" });
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (dropdown && activeIndex >= 0) document.getElementById(`${listId}-${activeIndex}`)?.click();
      else doSearch();
    }
  };

  const activeLabel = FILTER_ITEMS.find(f => f.value === filter)?.label ?? "Всі";
  const hasSugg     = query.trim().length >= SUGGESTION_MIN_CHARS;
  const formattedTotalCount = totalCount?.toLocaleString("uk-UA") ?? null;

  // shared dropdown class
  const dropClass =
    "absolute left-0 right-0 z-50 mt-2.5 overflow-hidden rounded-[20px] border border-sky-100/25 bg-[image:radial-gradient(circle_at_12%_-10%,rgba(125,211,252,0.20),transparent_38%),radial-gradient(circle_at_92%_110%,rgba(45,212,191,0.10),transparent_38%),linear-gradient(155deg,#243754_0%,#182a45_48%,#12233c_100%)] shadow-[0_32px_76px_rgba(2,6,23,0.58),0_12px_28px_rgba(2,6,23,0.36),0_0_0_1px_rgba(125,211,252,0.06),inset_0_1px_0_rgba(255,255,255,0.15)] ring-1 ring-black/10 animate-fadeIn";

  // active state for search bar
  const barActive = dropdown && (hasSugg || history.length > 0);

  return (
    <div ref={wrapperRef} className="site-product-search relative w-full min-w-0 max-w-full" suppressHydrationWarning
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          setDropdown(false);
          setFilterOpen(false);
        }
      }}
    >

      {/* ── Search bar row ──────────────────────────────────────────────── */}
      {/*
        NOTE: overflow-hidden clips absolutely-positioned children,
        so the filter DROPDOWN is rendered as a sibling BELOW this div.
        The filter BUTTON stays inside for correct visual placement.
      */}
      <div className={`group/search font-ui relative isolate flex h-11 w-full items-center overflow-hidden rounded-[16px] border transition-[background-color,border-color,box-shadow] duration-300 ease-out ${
        barActive
          ? "border-sky-300/65 bg-[image:linear-gradient(180deg,rgba(15,31,58,0.98)_0%,rgba(8,18,39,0.98)_100%)] shadow-[0_0_0_3px_rgba(56,189,248,0.13),0_12px_28px_rgba(2,6,23,0.44),0_4px_8px_rgba(2,6,23,0.34),inset_0_1px_0_rgba(255,255,255,0.13),inset_0_-1px_0_rgba(2,6,23,0.72)]"
          : "border-white/25 bg-[image:linear-gradient(180deg,rgba(30,45,72,0.94)_0%,rgba(12,24,48,0.96)_100%)] shadow-[0_9px_22px_rgba(2,6,23,0.38),0_3px_7px_rgba(2,6,23,0.30),inset_0_1px_0_rgba(255,255,255,0.14),inset_0_-1px_0_rgba(2,6,23,0.66)] hover:border-sky-200/40 hover:shadow-[0_13px_28px_rgba(2,6,23,0.44),0_4px_9px_rgba(2,6,23,0.34),inset_0_1px_0_rgba(255,255,255,0.16),inset_0_-1px_0_rgba(2,6,23,0.70)] focus-within:border-sky-300/65 focus-within:shadow-[0_0_0_3px_rgba(56,189,248,0.13),0_12px_28px_rgba(2,6,23,0.44),0_4px_8px_rgba(2,6,23,0.34),inset_0_1px_0_rgba(255,255,255,0.15)]"
      }`}>

        {/* One combined search action on the left: the old passive icon and
            the submit button duplicated the same magnifier at both ends. */}
        <button
          type="button"
          aria-label="Пошук"
          className="group relative flex min-w-10 self-stretch shrink-0 cursor-pointer items-center justify-center gap-1.5 overflow-hidden rounded-l-[15px] border-r border-rose-200/25 bg-[image:linear-gradient(145deg,#fb7185_0%,#e11d48_42%,#9f1239_100%)] px-3 text-white [text-shadow:0_1px_2px_rgba(76,5,25,0.7)] shadow-[inset_0_1px_0_rgba(255,255,255,0.34),inset_0_-3px_5px_rgba(76,5,25,0.34),4px_0_12px_rgba(225,29,72,0.18)] transition-[background-image,box-shadow,filter,transform] duration-200 ease-out before:pointer-events-none before:absolute before:inset-x-2 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-white/70 before:to-transparent hover:brightness-110 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.42),inset_0_-3px_5px_rgba(76,5,25,0.26),5px_0_18px_rgba(244,63,94,0.30)] active:translate-y-px active:brightness-95 active:shadow-[inset_0_3px_7px_rgba(76,5,25,0.40),2px_0_8px_rgba(225,29,72,0.16)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/80 sm:min-w-20 sm:px-3.5"
          onClick={() => doSearch()}
        >
          <Search size={15} strokeWidth={2.5} className="relative" aria-hidden="true" />
          <span className="relative hidden text-[11.5px] font-bold tracking-[0.05em] sm:inline">
            Пошук
          </span>
        </button>

        {/* input */}
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Пошук товарів"
          aria-autocomplete="list"
          aria-expanded={dropdown && hasSugg}
          aria-controls={dropdown && hasSugg ? listId : undefined}
          aria-activedescendant={dropdown && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
          placeholder="Назва, артикул, код..."
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          className="font-ui min-w-0 self-stretch flex-1 bg-[image:linear-gradient(180deg,rgba(255,255,255,0.025),transparent_45%,rgba(2,6,23,0.10))] px-3 py-1.5 text-[16px] font-semibold tracking-[-0.005em] text-slate-50 shadow-[inset_0_1px_2px_rgba(255,255,255,0.025),inset_0_-2px_5px_rgba(2,6,23,0.20)] outline-none placeholder:font-normal placeholder:text-slate-400/75 sm:text-[13px]"
          value={query}
          onChange={e => { setQuery(e.target.value); setDropdown(true); }}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={() => setIsComposing(false)}
          onFocus={() => { setDropdown(true); setFilterOpen(false); }}
          onKeyDown={onKey}
          data-search="true"
        />

        {/* clear */}
        {query && (
          <button
            type="button"
            aria-label="Очистити"
            className="grid w-10 shrink-0 self-stretch place-items-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-200"
            onClick={() => { setQuery(""); inputRef.current?.focus(); }}
          >
            <X size={14} strokeWidth={2.5} />
          </button>
        )}

        {/* ── filter trigger (visual part only — dropdown is outside) ── */}
        <button
          type="button"
          aria-label="Фільтр пошуку"
          title={`Поле пошуку — ${activeLabel}`}
          aria-expanded={filterOpen}
          onClick={() => { setFilterOpen(v => !v); setDropdown(false); }}
          className={`flex min-w-11 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-200 self-stretch shrink-0 items-center justify-center gap-1 border-l border-white/12 bg-[image:linear-gradient(180deg,rgba(255,255,255,0.07),rgba(255,255,255,0.015))] px-2.5 text-[11px] font-bold uppercase tracking-[0.06em] shadow-[inset_1px_0_0_rgba(255,255,255,0.025),inset_0_1px_0_rgba(255,255,255,0.07)] transition-[background-color,color,box-shadow] duration-300 ease-out sm:min-w-12 ${
            filterOpen
              ? "!bg-sky-500/15 text-sky-200 shadow-[inset_0_3px_8px_rgba(2,6,23,0.30),inset_1px_0_0_rgba(255,255,255,0.04)]"
              : filter !== "all"
              ? "text-sky-300 hover:bg-white/[0.06] hover:text-sky-100"
              : "text-slate-300 hover:bg-white/[0.06] hover:text-white"
          }`}
        >
          {filter === "all"
            ? <SlidersHorizontal size={13} strokeWidth={2} />
            : <span>{activeLabel}</span>
          }
          <ChevronDown
            size={10} strokeWidth={2.5}
            className={`transition-[color,transform] duration-300 ease-out ${filterOpen ? "rotate-180 text-sky-300" : ""}`}
          />
        </button>

      </div>

      {/* ── Filter dropdown ─────────────────────────────────────────────
          Rendered OUTSIDE overflow-hidden so it's not clipped.
          Positioned to align with the filter button at the right edge.
      ───────────────────────────────────────────────────────────────── */}
      {filterOpen && (
        <div className="absolute right-0 top-[calc(100%+5px)] z-[60] min-w-[130px] overflow-hidden rounded-[14px] border border-white/[0.10] bg-[rgba(9,14,30,0.98)] py-1 shadow-[0_18px_44px_rgba(2,6,23,0.58),0_6px_16px_rgba(2,6,23,0.32),inset_0_1px_0_rgba(255,255,255,0.07)] backdrop-blur-2xl animate-fadeIn">
          {FILTER_ITEMS.map(f => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              className={`flex min-h-11 w-full items-center justify-between gap-3 px-3.5 py-2 text-left text-[13px] font-semibold transition-colors duration-300 ease-out ${
                filter === f.value
                  ? "bg-sky-500/[0.13] text-sky-300"
                  : "text-slate-300 hover:bg-white/[0.07] hover:text-white"
              }`}
              onClick={() => { setFilter(f.value); setFilterOpen(false); inputRef.current?.focus(); }}
            >
              {f.label}
              {filter === f.value && (
                <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
              )}
            </button>
          ))}
        </div>
      )}

      {/* ── Suggestions dropdown (≥ 2 chars) ────────────────────────── */}
      {dropdown && hasSugg && (
        <div className={`${dropClass} search-suggest-panel`}>

          {(loading || suggestions.length > 0) && (
            <div className="flex min-h-12 items-center justify-between border-b border-white/[0.08] bg-white/[0.035] px-3.5 py-2.5 sm:px-4">
              <div className="min-w-0">
                <p className="truncate text-[13px] font-bold text-slate-100">
                  {totalCount != null
                    ? <>Знайдено <span className="tabular-nums text-sky-200">{formattedTotalCount}</span> {pluralizeProducts(totalCount)}</>
                    : "Пошук товарів"}
                  {filter !== "all" ? <span className="font-semibold text-slate-400"> · {activeLabel}</span> : null}
                </p>
                {fallback ? (
                  <p className="mt-0.5 truncate text-[12px] font-medium text-slate-400">
                    Показано результати для <span className="font-semibold text-amber-300">«{fallback}»</span>
                  </p>
                ) : null}
              </div>
              {loading
                ? <span className="ml-3 inline-flex items-center gap-2 rounded-full border border-sky-300/10 bg-sky-400/[0.06] px-2.5 py-1 text-[10px] font-semibold text-sky-300/80"><span className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-slate-600 border-t-sky-400" />Оновлення</span>
                : null
              }
            </div>
          )}

          {/* empty */}
          {loading && suggestions.length === 0 && (
            <div className="space-y-1.5 p-2" aria-label="Завантаження товарів" aria-live="polite">
              {[0, 1, 2].map((item) => (
                <div key={item} className="flex animate-pulse items-center gap-3 rounded-[15px] border border-white/[0.04] bg-white/[0.025] p-2.5">
                  <span className="h-12 w-12 shrink-0 rounded-xl bg-white/[0.07] sm:h-14 sm:w-14" />
                  <span className="min-w-0 flex-1">
                    <span className="block h-3 w-[82%] rounded-full bg-white/[0.08]" />
                    <span className="mt-2 block h-2.5 w-[48%] rounded-full bg-white/[0.05]" />
                  </span>
                  <span className="h-5 w-16 rounded-full bg-emerald-300/[0.07]" />
                </div>
              ))}
            </div>
          )}

          {!loading && suggestions.length === 0 && (
            <div className="px-4 pt-4 pb-1">
              <p role="status" className="text-[15px] font-bold leading-snug text-white">
                {searchError || "Товарів за цим запитом немає"}
              </p>
              {searchError ? (
                <button type="button" className="mt-1 min-h-11 text-sm font-semibold text-sky-200 underline underline-offset-4" onClick={() => setRetry(value => value + 1)}>
                  Повторити пошук
                </button>
              ) : (
                <>
                  <p className="mt-1 text-[13px] leading-5 text-slate-200">
                    {filter === "all"
                      ? hasArticleSlash(query)
                        ? "Перевірте обидві частини артикулу. Для номера з дробом потрібен повний збіг."
                        : "Перевірте артикул, скоротіть назву або надішліть VIN для підбору деталі."
                      : `Зараз пошук обмежено полем «${activeLabel}».`}
                  </p>
                  {filter !== "all" && (
                    <button
                      type="button"
                      className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-sky-200 px-3 text-sm font-bold text-sky-950 hover:bg-sky-100"
                      onClick={() => { setFilter("all"); inputRef.current?.focus(); }}
                    >
                      <Search size={16} aria-hidden="true" />
                      Шукати в усіх полях
                    </button>
                  )}
                  <SmartLink
                    href="/pidbir-za-vin"
                    prefetch={false}
                    className="mt-2 flex min-h-11 items-center gap-2 rounded-md text-sm font-bold text-sky-200 hover:text-white hover:underline"
                    onNavigate={() => { setDropdown(false); setQuery(""); }}
                  >
                    <CarFront size={18} aria-hidden="true" />
                    Підібрати за VIN
                    <ChevronRight className="ml-auto" size={16} aria-hidden="true" />
                  </SmartLink>
                </>
              )}
            </div>
          )}

          {/* Desktop: categories/producers beside the products; phones: a row of chips above them. */}
          <div className="search-suggest-body" data-has-facets={facets ? "" : undefined}>
          {facets ? (
            <nav aria-label="Категорії та виробники" className="search-facets">
              {facets.categories.length ? <p className="search-facets-title">Категорії</p> : null}
              {facets.categories.map((facet) => (
                <SmartLink key={`c:${facet.href}`} href={facet.href} className="search-facet"
                  onClick={() => { setDropdown(false); setQuery(""); }}>
                  <LayoutGrid size={13} aria-hidden="true" />
                  <span className="search-facet-label">{facet.label}</span>
                  <span className="search-facet-count">{facet.count.toLocaleString("uk-UA")}</span>
                </SmartLink>
              ))}
              {facets.producers.length ? <p className="search-facets-title">Виробники</p> : null}
              {facets.producers.map((facet) => (
                <SmartLink key={`p:${facet.href}`} href={facet.href} className="search-facet" data-kind="producer"
                  onClick={() => { setDropdown(false); setQuery(""); }}>
                  <Factory size={13} aria-hidden="true" />
                  <span className="search-facet-label">{facet.label}</span>
                  <span className="search-facet-count">{facet.count.toLocaleString("uk-UA")}</span>
                </SmartLink>
              ))}
            </nav>
          ) : null}

          {/* items */}
          <div id={listId} role="listbox" aria-label="Знайдені товари" hidden={suggestions.length === 0} aria-busy={loading || loadingMore} className="search-suggest-list max-h-[min(62svh,410px)] space-y-1 overflow-y-auto overscroll-contain p-1.5 [scrollbar-gutter:stable] sm:p-2">
          {suggestions.map((p, i) => {
            const displayName = suggestionDisplayName(p.name) || p.article || p.code;
            const priceStr = formatUAH(p.priceEuro, euroRate);
            // A partner sees the promo price itself (regular one struck
            // through); everyone else sees the discount size, as in the catalog.
            const partnerPromo = findPartnerPromo(partnerPromos, [p.code, p.article]);
            const promoStr =
              partnerPromo && (typeof p.priceEuro !== "number" || partnerPromo.euro < p.priceEuro)
                ? formatUAH(partnerPromo.euro, euroRate)
                : null;
            const teaserPercent =
              !promoStr && p.hasPromo && typeof p.promoPercent === "number" && p.promoPercent > 0 && p.promoPercent < 100
                ? Math.round(p.promoPercent)
                : null;
            const inStock = Number.isFinite(p.quantity) && p.quantity > 0;
            const productHref = buildProductPath({
              code: p.code,
              article: p.article,
              name: p.name,
              producer: p.producer,
            });
            return (
              <SmartLink
                key={p.code}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={activeIndex === i}
                style={activeIndex === i ? { backgroundColor: "rgba(125,211,252,0.15)" } : undefined}
                href={productHref}
                className="font-ui group relative grid w-full grid-cols-[48px_minmax(0,1fr)] cursor-pointer items-center gap-x-2.5 gap-y-1.5 min-[480px]:flex overflow-hidden rounded-[15px] border border-transparent bg-white/[0.025] px-2.5 py-2.5 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.025)] transition-[background-color,border-color,box-shadow,transform] duration-200 ease-out hover:-translate-y-px hover:border-sky-300/15 hover:bg-sky-300/[0.065] hover:shadow-[0_9px_22px_rgba(2,6,23,0.22),inset_0_1px_0_rgba(255,255,255,0.045)] active:translate-y-0 active:bg-white/[0.08] sm:gap-3 sm:px-3 sm:py-3"
                onClick={() => {
                  const price =
                    typeof p.priceEuro === "number" &&
                    Number.isFinite(p.priceEuro) &&
                    p.priceEuro > 0 &&
                    euroRate != null
                      ? Math.round(p.priceEuro * euroRate)
                      : null;
                  pushEcommerceEvent("select_item", {
                    currency: "UAH",
                    item_list_id: "search_suggestions",
                    item_list_name: "Пошукові підказки",
                    items: [
                      {
                        item_id: p.code || p.article,
                        item_name: p.name || "Товар",
                        ...(p.producer ? { item_brand: p.producer } : {}),
                        ...(p.article ? { item_variant: p.article } : {}),
                        item_list_id: "search_suggestions",
                        item_list_name: "Пошукові підказки",
                        index: i,
                        ...(price != null ? { price } : {}),
                        quantity: 1,
                      },
                    ],
                  });
                  setDropdown(false); setQuery("");
                }}
              >
                <div className="h-12 w-12 shrink-0 max-[480px]:self-start sm:h-14 sm:w-14">
                  <SuggestionImage code={p.code} article={p.article} name={displayName} hasPhoto={p.hasPhoto} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 wrap-anywhere text-[13px] font-bold leading-[1.3] tracking-[-0.01em] text-slate-100 transition-colors group-hover:text-white sm:text-[13.5px]">
                    {displayName}
                  </p>
                  <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5">
                    {p.article && (
                      <span className="rounded-md border border-white/[0.07] bg-white/[0.055] px-1.5 py-0.5 max-w-full truncate font-mono text-[11px] font-semibold text-slate-200">
                        {p.article}
                      </span>
                    )}
                    {p.producer && (
                      <span className="max-w-[90px] truncate rounded-md bg-sky-400/[0.07] px-1.5 py-0.5 text-[11px] font-bold text-sky-200 sm:max-w-[150px]">
                        {p.producer}
                      </span>
                    )}
                  </div>
                </div>
                <div className="col-start-2 flex flex-wrap items-center justify-between gap-1.5 min-[480px]:ml-0.5 min-[480px]:shrink-0 min-[480px]:flex-col min-[480px]:items-end min-[480px]:justify-center">
                  {promoStr ? (
                    <span className="flex flex-col items-end leading-none">
                      {priceStr ? (
                        <s className="whitespace-nowrap text-[11px] font-bold text-slate-300 decoration-rose-400/80 sm:text-[11px]">
                          <span className="sr-only">Звичайна ціна: </span>{priceStr}
                        </s>
                      ) : null}
                      <span className="mt-0.5 whitespace-nowrap text-[14px] font-black tracking-[-0.02em] text-rose-300 sm:text-[13.5px]">
                        <span className="sr-only">Ціна зі знижкою: </span>{promoStr}
                      </span>
                    </span>
                  ) : priceStr ? (
                    <span className="flex items-center gap-1.5">
                      {teaserPercent ? (
                        <span className="whitespace-nowrap rounded-full border border-rose-300/20 bg-rose-400/[0.12] px-1.5 py-0.5 text-[9px] font-black text-rose-200" title="Знижка для партнерів">
                          −{teaserPercent}%
                        </span>
                      ) : null}
                      <span className="whitespace-nowrap text-[14px] font-black tracking-[-0.02em] text-emerald-300 sm:text-[13.5px]">{priceStr}</span>
                    </span>
                  ) : (
                    <span className="text-[12px] font-semibold leading-tight text-slate-200">Ціна за запитом</span>
                  )}
                  {inStock ? (
                    <span className="flex items-center gap-1 whitespace-nowrap rounded-full border border-emerald-300/15 bg-emerald-400/[0.07] px-1.5 py-0.5 text-[11px] font-semibold text-emerald-200">
                      <PackageCheck size={12} aria-hidden="true" />
                      <span className="max-sm:sr-only">В наявності · </span>
                      <span className="tabular-nums">{p.quantity} шт.</span>
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-[11px] font-semibold text-amber-200">
                      <Clock size={12} aria-hidden="true" />
                      {p.quantity === 0 && (priceStr || promoStr) ? "Під замовлення" : "Наявність уточнюйте"}
                    </span>
                  )}
                </div>
              </SmartLink>
            );
          })}
          </div>
          </div>

          {moreError ? <p role="alert" className="px-4 py-2 text-xs text-rose-300">{moreError}</p> : null}
          {nextCursor ? (
            <button type="button" onClick={() => void loadMoreSuggestions()} disabled={loadingMore || loading}
              aria-busy={loadingMore}
              className="flex min-h-11 w-full items-center justify-center border-t border-white/10 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-white/5 disabled:opacity-60">
              {loadingMore ? "Завантаження…" : moreError ? "Повторити завантаження" : "Показати ще товари"}
            </button>
          ) : null}

          {/* show all */}
          {suggestions.length > 0 ? <button
            type="button"
            className="font-ui group flex w-full cursor-pointer items-center justify-center gap-2.5 border-t border-white/[0.08] bg-[image:linear-gradient(180deg,rgba(255,255,255,0.035),rgba(56,189,248,0.045))] px-4 py-3.5 text-[12px] font-bold text-sky-300 transition-[background-color,color] duration-200 hover:bg-sky-400/[0.09] hover:text-sky-100"
            onClick={() => doSearch()}
          >
            <span>Показати всі результати</span>
            {formattedTotalCount !== null ? (
              <span className="inline-flex min-w-7 items-center justify-center rounded-full border border-sky-200/15 bg-sky-300/[0.10] px-2 py-0.5 text-[10.5px] font-black tabular-nums text-sky-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-colors group-hover:bg-sky-200/[0.16]">
                {formattedTotalCount}
              </span>
            ) : loading ? (
              <span className="h-5 w-9 animate-pulse rounded-full bg-white/[0.07]" aria-hidden="true" />
            ) : null}
            <ChevronRight size={12} strokeWidth={2.5} className="transition-colors duration-300 group-hover:text-sky-200" />
          </button> : null}
        </div>
      )}

      {/* ── History dropdown (< 2 chars) ─────────────────────────────── */}
      {dropdown && !hasSugg && history.length > 0 && (
        <div className={dropClass}>
          <div className="flex items-center justify-between border-b border-white/[0.07] bg-white/[0.03] px-4 py-2.5">
            <span className="flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-[0.06em] text-slate-300">
              <Clock size={10} strokeWidth={2} />
              Історія
            </span>
            <button
              type="button"
              aria-label="Очистити історію"
              className="min-h-9 text-[12px] font-semibold text-sky-200 transition-colors hover:text-rose-200"
              onClick={() => {
                if (typeof window !== "undefined") safeRemoveStorageItem(window.localStorage, "searchHistory");
                setHistory([]);
              }}
            >
              Очистити
            </button>
          </div>
          {history.map((item, i) => (
            <button
              key={item}
              type="button"
              className={`font-ui group flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-[13px] font-semibold text-slate-300 transition-colors duration-100 hover:bg-white/[0.055] hover:text-white cursor-pointer ${
                i < history.length - 1 ? "border-b border-white/[0.04]" : ""
              }`}
              onClick={() => doSearch(item)}
            >
              <Clock size={13} className="shrink-0 text-sky-500/70" strokeWidth={2} />
              <span className="min-w-0 flex-1 truncate">{item}</span>
              <ChevronRight size={12} className="shrink-0 text-slate-600 transition-colors duration-300 group-hover:text-sky-400" strokeWidth={2} />
            </button>
          ))}
        </div>
      )}
      {mobileDialog && !hasSugg && !filterOpen && (
        <div className="search-examples">
          {["Фільтр масляний", "Гальмівні колодки", "Амортизатор"].map(hint => (
            <button key={hint} type="button" onClick={() => {
              setQuery(hint);
              setFilter("all");
              setDropdown(true);
              inputRef.current?.focus({ preventScroll: true });
            }}>
              {hint}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default SearchBar;
