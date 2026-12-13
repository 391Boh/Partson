"use client";

import dynamic from "next/dynamic";
import { lazy, Suspense, startTransition, useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { prepareHomeBackdrop } from "app/lib/home-backdrop-assets";
import { whenFullStylesheetReady } from "app/lib/full-stylesheet";

import SectionBoundary from "./SectionBoundary";
import HomePickerHydration, { releaseHomePickerHydration } from "./HomePickerHydration";
import { prefetchManufacturerCounts } from "app/lib/manufacturer-counts-client";
import { scheduleBackgroundTask } from "app/lib/schedule-background-task";
import { HOME_SECTION_IDS } from "app/lib/home-sections";

const MAX_SCROLL_MOUNT_DELAY_MS = 320;
const SCROLL_SETTLE_RETRY_MS = 80;
// Auto/product/brands each watch their own proximity IntersectionObserver
// independently. On a normal-to-fast scroll, two or three of them can cross
// that threshold within the same second and commit their (real, non-trivial)
// React trees back to back — profiling a scroll through the homepage showed
// this compounding into the worst style-recalc/paint stalls (150ms+), well
// above any single section's own cost. Staggering actual mounts across
// sibling sections spreads that unavoidable paint cost over more frames
// instead of letting it land in one burst.
const MIN_SECTION_MOUNT_STAGGER_MS = 220;
let lastSectionMountAt = 0;

const loadProductSection = () => import("./tovar");
const loadAutoSection = () => import("./Auto");
const loadBrandsSection = () => import("./Brands");
const preloadBrandsSection = () => {
  void prefetchManufacturerCounts();
  return loadBrandsSection();
};

const ProductFetcher = dynamic(loadProductSection, {
  ssr: false,
  loading: () => null,
});
const BrandCarousel = dynamic(loadBrandsSection, {
  ssr: false,
  loading: () => null,
});
// Server-rendered variants: the homepage passes the category tree and the
// maker list, so these arrive in the HTML with no loading preview at all.
// React.lazy preserves SSR without next/dynamic's eager script preloads.
// The surrounding hydration boundary starts each import only near its section.
const ServerAuto = lazy(loadAutoSection);
const ServerProductFetcher = lazy(loadProductSection);
const ServerBrandCarousel = lazy(loadBrandsSection);

const noop = () => {};

function ServerHomeSection({
  children,
  className,
  id,
  label,
}: {
  children: ReactNode;
  className: string;
  id: string;
  label: string;
}) {
  return (
    <section
      id={id}
      tabIndex={id ? -1 : undefined}
      className={`section-reveal home-section-stage ${className} relative w-full home-slot-ready`}
      aria-label={label}
    >
      <span className="home-scroll-seam" aria-hidden="true" />
      <div className="home-deferred-content is-ready">
        <Suspense fallback={
          <div className="page-shell-inline py-8">
            <h2 className="home-loading-title">{label}</h2>
            <a className="inline-flex min-h-11 items-center underline" href={
              id === HOME_SECTION_IDS.auto ? "/auto" : id === HOME_SECTION_IDS.categories ? "/groups" : "/manufacturers"
            }>Відкрити довідник</a>
          </div>
        }>
          <HomePickerHydration id={id}>{children}</HomePickerHydration>
        </Suspense>
      </div>
    </section>
  );
}

type DeferredHomeSectionProps = {
  children: (onReady: () => void, loadError: unknown) => ReactNode;
  className: string;
  /** Anchor the hero's part-finder buttons scroll to. */
  id?: string;
  label: string;
  preload: () => Promise<unknown>;
  tone: "auto" | "product" | "brands";
};

function DeferredHomeSection({
  children,
  className,
  id,
  label,
  preload,
  tone,
}: DeferredHomeSectionProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const loadingObserverRef = useRef<IntersectionObserver | null>(null);
  const [shouldMount, setShouldMount] = useState(false);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const markReady = useCallback(() => setReady(true), []);

  useEffect(() => {
    if (ready) loadingObserverRef.current?.disconnect();
  }, [ready]);

  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;

    let mountTimer: number | null = null;
    let mountRequestedAt = 0;
    let mountRequested = false;
    let cancelled = false;
    let nearObserver: IntersectionObserver | null = null;
    let visibleObserver: IntersectionObserver | null = null;
    let nearViewport = false;
    let inViewport = false;
    let visibleSince = 0;
    let cancelPreparation: (() => void) | undefined;
    let onScroll: (() => void) | null = null;
    const mountWhenScrollSettles = () => {
      if (cancelled) return;
      const isScrolling = document.documentElement.classList.contains("is-scrolling");
      const waitedMs = performance.now() - mountRequestedAt;

      // Avoid committing a large React tree on the first frame of a gesture,
      // but keep the wait bounded. Previously a long trackpad gesture or a
      // scrollbar drag could postpone mounting indefinitely, leaving a user
      // who had already reached the section looking at only its skeleton.
      // startTransition below still lets React yield to input if the gesture
      // is active when the short deadline expires.
      // Code may warm ahead of the viewport, but do not spend a scroll frame
      // laying out an unseen section. Once visible, keep the wait bounded.
      const visibleWait = inViewport ? performance.now() - Math.max(mountRequestedAt, visibleSince) : waitedMs;
      if (isScrolling && (!inViewport || visibleWait < MAX_SCROLL_MOUNT_DELAY_MS)) {
        mountTimer = window.setTimeout(mountWhenScrollSettles, SCROLL_SETTLE_RETRY_MS);
        return;
      }

      const now = performance.now();
      const sinceLastMount = now - lastSectionMountAt;
      if (sinceLastMount < MIN_SECTION_MOUNT_STAGGER_MS) {
        mountTimer = window.setTimeout(
          mountWhenScrollSettles,
          MIN_SECTION_MOUNT_STAGGER_MS - sinceLastMount
        );
        return;
      }

      lastSectionMountAt = now;
      startTransition(() => setShouldMount(true));
    };

    const requestMount = () => {
      if (cancelled || mountRequested) return;
      mountRequested = true;
      cancelPreparation?.();
      if (onScroll) window.removeEventListener("scroll", onScroll);
      nearObserver?.disconnect();
      // Keep visibility tracking until ready so a pending preview can pause
      // its motion even while code/styles/data are still arriving.
      // Fetch while the bounded scroll-settle delay runs. Only this section's
      // chunk/data are warmed; unused catalogue modules stay off the network.
      // The dynamic component/error boundary handles an actual load failure.
      // Start the mount queue only when code is available. Otherwise several
      // suspended dynamic imports can resolve and commit together, bypassing
      // the spacing between setShouldMount calls entirely.
      // Also wait for the full stylesheet: this content is outside the
      // homepage's inlined critical CSS (app/lib/full-stylesheet.ts).
      // Decoration downloads run alongside the code, but never gate a usable
      // catalogue (a slow backdrop used to hold mounting for up to 1800ms).
      void prepareHomeBackdrop(tone);
      void Promise.all([
        preload().catch(() => undefined),
        whenFullStylesheetReady({ priority: window.scrollY > 0 ? "high" : "low" }),
      ]).then(() => {
        if (cancelled) return;
        mountRequestedAt = performance.now();
        mountWhenScrollSettles();
      }).catch((error: unknown) => {
        if (cancelled) return;
        visibleObserver?.disconnect();
        setLoadError(error);
        setShouldMount(true);
        setReady(true);
      });
    };

    const cleanup = () => {
      cancelled = true;
      cancelPreparation?.();
      nearObserver?.disconnect();
      visibleObserver?.disconnect();
      if (mountTimer !== null) window.clearTimeout(mountTimer);
      if (onScroll) window.removeEventListener("scroll", onScroll);
    };

    if (typeof IntersectionObserver === "undefined") {
      requestMount();
      return cleanup;
    }

    const connection = (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }).connection;
    const conserveData = connection?.saveData ||
      connection?.effectiveType === "slow-2g" || connection?.effectiveType === "2g";
    section.toggleAttribute("data-loading-still", Boolean(conserveData));

    // A slot can already intersect the prefetch margin on first paint. In
    // that case IntersectionObserver won't notify us again as scrolling
    // brings it into view. Start promptly on that first real scroll, even
    // while an unrelated slow resource is holding window.load open.
    onScroll = () => {
      if (nearViewport) requestMount();
    };
    window.addEventListener("scroll", onScroll, { passive: true });

    nearObserver = new IntersectionObserver(
      ([entry]) => {
        nearViewport = Boolean(entry?.isIntersecting);
        if (!entry?.isIntersecting || mountRequested) return;
        nearObserver?.disconnect();
        // Only an actual scrolled/restored position means the visitor already
        // moved past the hero and needs this section promptly. A section
        // merely being visible at scrollY 0 is not that — on a common
        // ~900px-tall laptop viewport, the hero (~500-600px incl. header)
        // already leaves Auto's slot peeking into view on first paint, so
        // checking visibility alone made this fire immediately for most
        // real users, mounting a full section tree while the hero photo/LCP
        // was still loading (measured: this is what regressed LCP and CLS).
        if (window.scrollY > 0) {
          requestMount();
          return;
        }
        // The idle queue below starts independently of third-party frames.
        // Intersection alone must not compete with the hero's LCP.
      },
      { rootMargin: conserveData ? "0px" : "800px 0px", threshold: 0 }
    );
    // If the user reaches a queued section before window.load/an idle slot,
    // bypass that background wait. Fast scrolling cannot leave it parked
    // behind a slow image or an unrelated third-party request.
    //
    // IntersectionObserver always delivers one callback immediately on
    // observe() reporting the *current* state — for a section already inside
    // the viewport at scrollY 0 (a common ~900px laptop viewport already
    // shows part of Auto below a ~500-600px hero), that first callback alone
    // used to trigger an unconditional, unstaggered requestMount() here,
    // reintroducing the exact premature-mount-during-LCP regression the
    // nearObserver fix above addresses. Skip that initial snapshot and only
    // act on a real, later transition into view from an actual scroll.
    let visibleObserverPrimed = false;
    visibleObserver = new IntersectionObserver(([entry]) => {
      const visible = Boolean(entry?.isIntersecting);
      if (visible && !inViewport) visibleSince = performance.now();
      inViewport = visible;
      // A loading surface only needs motion while someone can see it.
      section.toggleAttribute("data-loading-visible", Boolean(entry?.isIntersecting));
      if (!visibleObserverPrimed) {
        visibleObserverPrimed = true;
        return;
      }
      if (entry?.isIntersecting) requestMount();
    });
    loadingObserverRef.current = visibleObserver;
    nearObserver.observe(section);
    visibleObserver.observe(section);
    // Prepare only nearby modules after critical resources finish. This keeps
    // the first catalogue ready before a gesture without downloading/mounting
    // every offscreen section or racing the hero image on a cold connection.
    if (!conserveData) {
      cancelPreparation = scheduleBackgroundTask(() => {
        // Every slot owns an idle callback, including those thousands of
        // pixels below the viewport. Warming/mounting all of them here used
        // to bypass the proximity observer and compete with the first tap.
        if (!nearViewport) return;
        // Warm code without constructing an offscreen catalogue tree yet.
        // On phones the hero and blog push Auto below the first viewport;
        // committing it during a first login tap creates a needless long task.
        // Actual scroll/anchor intent above still mounts promptly.
        if (nearViewport && section.getBoundingClientRect().top < window.innerHeight) {
          requestMount();
          return;
        }
        void preload().catch(() => undefined);
      }, { delayMs: 900 + (tone === "auto" ? 0 : tone === "product" ? 250 : 500), waitForLoad: false });
    }
    return cleanup;
  }, [preload, tone]);

  useEffect(() => {
    if (!shouldMount || ready) return;
    // Never leave an error-boundary message hidden behind the preparation
    // layer if a data request or a chunk stalls on a poor connection.
    const safetyTimer = window.setTimeout(markReady, 8_000);
    return () => window.clearTimeout(safetyTimer);
  }, [markReady, ready, shouldMount]);

  return (
    <section
      ref={sectionRef}
      id={id}
      // Focus target after a hero jump, so keyboard users continue from here.
      tabIndex={id ? -1 : undefined}
      className={`section-reveal home-section-stage ${className} relative w-full ${ready ? "home-slot-ready" : ""}`}
      aria-busy={!ready}
      aria-label={label}
    >
      <span className="home-scroll-seam" aria-hidden="true" />
      {shouldMount ? (
        <div className={`home-deferred-content ${ready ? "is-ready" : ""}`}>
          {children(markReady, loadError)}
        </div>
      ) : null}
      <div
        className={`home-section-skeleton home-section-skeleton-${tone} ${ready ? "is-ready" : ""}`}
        aria-hidden="true"
      >
        <div className="home-loading-preview page-shell-inline">
          <p className="home-loading-title">{label}</p>
          <div className="home-loading-status">
            <span aria-hidden="true" />
            Готуємо добірку для вас
          </div>
          <div className="home-loading-grid">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="home-loading-tile">
                <span className="home-loading-art" />
                <span className="home-loading-lines"><span /><span /></span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

type HomeDeferredStackProps = {
  /** Category tree ({name, children}) rendered on the server when present. */
  initialProductTree?: unknown[] | null;
  /** Maker tiles rendered on the server when present. */
  initialSyncedBrands?: Array<{
    name: string;
    logo: string | null;
    description: string;
    productCount?: number;
    groupsCount?: number;
  }> | null;
};

export default function HomeDeferredStack({ initialProductTree, initialSyncedBrands }: HomeDeferredStackProps = {}) {
  useEffect(() => () => releaseHomePickerHydration(), []);

  return (
    <>
      {/* The car picker needs no server data: always in the HTML. */}
      <ServerHomeSection
        className="home-slot-auto"
        id={HOME_SECTION_IDS.auto}
        label="Підбір запчастин за автомобілем"
      >
        <SectionBoundary title="Модуль підбору авто тимчасово недоступний" onError={noop}>
          <ServerAuto playEntranceAnimations={false} showSummary />
        </SectionBoundary>
      </ServerHomeSection>

      {initialProductTree && initialProductTree.length > 0 ? (
        <ServerHomeSection
          className="home-slot-product"
          id={HOME_SECTION_IDS.categories}
          label="Каталог груп товарів"
        >
          <SectionBoundary title="Модуль товарів тимчасово недоступний" onError={noop}>
            <ServerProductFetcher products={initialProductTree} playEntranceAnimations={false} />
          </SectionBoundary>
        </ServerHomeSection>
      ) : (
        <DeferredHomeSection
          className="home-slot-product"
          id={HOME_SECTION_IDS.categories}
          label="Каталог груп товарів"
          preload={loadProductSection}
          tone="product"
        >
          {(onReady, error) => (
            <SectionBoundary title="Модуль товарів тимчасово недоступний" onError={onReady} loadError={error}>
              <ProductFetcher playEntranceAnimations={false} onReady={onReady} />
            </SectionBoundary>
          )}
        </DeferredHomeSection>
      )}

      {initialSyncedBrands && initialSyncedBrands.length > 0 ? (
        <ServerHomeSection id="vyrobnyky-zapchastyn" className="home-slot-brands" label="Виробники автозапчастин">
          <SectionBoundary title="Модуль брендів тимчасово недоступний" onError={noop}>
            <ServerBrandCarousel initialSyncedBrands={initialSyncedBrands} playEntranceAnimations={false} />
          </SectionBoundary>
        </ServerHomeSection>
      ) : (
        <DeferredHomeSection
          className="home-slot-brands"
          label="Виробники автозапчастин"
          preload={preloadBrandsSection}
          tone="brands"
        >
          {(onReady, error) => (
            <SectionBoundary title="Модуль брендів тимчасово недоступний" onError={onReady} loadError={error}>
              <BrandCarousel playEntranceAnimations={false} onReady={onReady} />
            </SectionBoundary>
          )}
        </DeferredHomeSection>
      )}
    </>
  );
}
