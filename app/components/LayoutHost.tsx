'use client';

import type { ComponentType, ReactNode } from "react";
import { fetchCatalogTree } from "app/lib/onec-proxy-client";
import { Suspense, startTransition, useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { loadDeferredUi } from "app/lib/deferred-stylesheet";
import type { LayoutAccountRuntimeProps } from "./LayoutAccountRuntime";
import Header from "./Header";
import PageScrollMotion from "./PageScrollMotion";
import PullToRefresh from "./PullToRefresh";
import ScrollPerformanceGuard from "./ScrollPerformanceGuard";
import NavigationProgress from "./NavigationProgress";
import PageTransition from "./PageTransition";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChartNoAxesCombined, ChevronUp, FolderTree, MessageCircle, Plus, ScanBarcode, Shield } from "lucide-react";
import {
  CATALOG_PAGE_CACHE_VERSION,
  CATALOG_PRODUCTS_CACHE_KEY,
  CATALOG_PRODUCTS_CACHE_TTL_MS,
} from "app/lib/catalog-client-cache";
import { GOOGLE_REDIRECT_PENDING_KEY } from "app/lib/auth-storage";
import { useFirebaseAuthState } from "app/lib/firebase-auth-state";
import { scheduleBackgroundTask } from "app/lib/schedule-background-task";
import { clearHistoryScroll, markHistoryScroll, preferredScrollBehavior } from "app/lib/scroll-behavior";
import { prefetchRoute } from "app/lib/route-prefetch";
import type { ProductFullEditTarget } from "./ProductFullEditModal";
import type { ProductCreatePrefill } from "./ProductCreateModal";
import type { AdminPanelNavigation } from "./AdminChatPanel";

// Quiet time after the last scroll before html.is-scrolling is removed.
const SCROLL_SETTLE_MS = 250;

const ProductCreateModal = dynamic(() => loadDeferredUi(() => import("./ProductCreateModal")), {
  ssr: false,
});

const ProductFullEditModal = dynamic(() => loadDeferredUi(() => import("./ProductFullEditModal")), {
  ssr: false,
});

const AdminCatalogWindow = dynamic(() => loadDeferredUi(() => import("./AdminCatalogWindow")), {
  ssr: false,
});

const AdminOverviewWindow = dynamic(() => loadDeferredUi(() => import("./AdminOverviewWindow")), {
  ssr: false,
  loading: () => <div className="admin-overview-loading" role="status">Завантаження огляду…</div>,
});

interface LayoutHostProps {
  children: ReactNode;
}


type AdminChatPanelComponentProps = {
  isOpen: boolean;
  navigation?: AdminPanelNavigation | null;
  isPinned?: boolean;
  onClose: () => void;
  onPinnedChange?: (isPinned: boolean) => void;
  onNotificationCountChange?: (count: number) => void;
};

type TelegramChatComponentProps = {
  isOpen: boolean;
  onClose: () => void;
  prefillMessage?: string | null;
  onPrefillSent?: () => void;
};

type ChatButtonComponentProps = {
  onClick: () => void;
  unreadCount: number;
};

type RouteViewState = {
  isEmbeddedProductView: boolean;
};

const PRIMARY_WARMUP_ROUTES = [
  "/",
  "/katalog",
  "/groups",
  "/manufacturers",
  "/auto",
  "/katalog?tab=auto",
  "/katalog?tab=category",
  "/inform/delivery",
  "/inform/payment",
  "/inform/about",
  "/inform/location",
  "/inform/warranty",
  "/inform/returns",
  "/inform/diagnostics",
  "/inform/privacy",
] as const;

const shouldUseLightNetworkWarmup = () => {
  const connection = (navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  }).connection;
  const isSlowConnection =
    Boolean(connection?.saveData) ||
    (typeof connection?.effectiveType === "string" &&
      connection.effectiveType.includes("2g"));
  const deviceMemory = (navigator as Navigator & { deviceMemory?: number })
    .deviceMemory;
  const isLowMemoryDevice =
    typeof deviceMemory === "number" && deviceMemory > 0 && deviceMemory <= 4;
  // Without a hover there is no signal that the visitor will go to these
  // routes, and each one pulls in its critical CSS and hero photo.
  const isTouchOnly = window.matchMedia("(hover: none)").matches;
  return isSlowConnection || isLowMemoryDevice || isTouchOnly;
};

const isNavigationClick = (event: Event) => {
  const target = event.target;
  const element =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;
  const anchor = element?.closest("a[href]") as HTMLAnchorElement | null;
  if (!anchor || anchor.target === "_blank") return false;

  const href = anchor.getAttribute("href") || "";
  if (
    !href ||
    href.startsWith("#") ||
    href.startsWith("javascript:") ||
    href.startsWith("mailto:") ||
    href.startsWith("tel:")
  ) {
    return false;
  }

  try {
    const url = new URL(anchor.href);
    return url.origin === window.location.origin;
  } catch {
    return false;
  }
};

function RouteViewStateSync({
  pathname,
  onChange,
}: {
  pathname: string;
  onChange: (state: RouteViewState) => void;
}) {
  const searchParams = useSearchParams();
  const viewParam = searchParams?.get("view") ?? null;

  useEffect(() => {
    onChange({
      isEmbeddedProductView:
        pathname.startsWith("/product/") && viewParam === "modal",
    });
  }, [onChange, pathname, viewParam]);

  return null;
}

// Pages whose dark photographic hero starts under the fixed header: there the
// header is transparent at the very top, like on the homepage.
const hasTransparentHeaderAtTop = (pathname: string) =>
  pathname === "/" || /^\/(?:auto|groups|manufacturers|inform)(?:\/|$)/.test(pathname);

// Keep visibility updates local: crossing the sentinel must not render the
// account runtime, chat controls and navigation on every page.
function PageHeader({ pathname, sentinelRef }: { pathname: string; sentinelRef: { current: HTMLSpanElement | null } }) {
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hasTransparentHeaderAtTop(pathname)) return;
    const sentinel = sentinelRef.current;
    const backdrop = hostRef.current?.querySelector<HTMLElement>(".site-header-shell > span[aria-hidden='true']");
    if (!sentinel || !backdrop || typeof IntersectionObserver === "undefined") return;
    // Only the background opacity depends on scroll position. Updating that
    // plane avoids rendering the header's menus/search/account, let alone
    // LayoutHost, at both ends of each trip through the top boundary.
    const observer = new IntersectionObserver(
      ([entry]) => { backdrop.style.opacity = entry?.isIntersecting ? "0" : "1"; },
      { threshold: 0.01 }
    );
    observer.observe(sentinel);
    return () => {
      observer.disconnect();
      backdrop.style.removeProperty("opacity");
    };
  }, [pathname, sentinelRef]);
  return <div ref={hostRef}><Header transparentAtTop={hasTransparentHeaderAtTop(pathname)} /></div>;
}

function ScrollToTopButton({ sentinelRef }: { sentinelRef: { current: HTMLSpanElement | null } }) {
  const [showScrollTop, setShowScrollTop] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      ([entry]) => setShowScrollTop(!entry?.isIntersecting),
      { rootMargin: "300px 0px 0px 0px", threshold: 0 }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinelRef]);
  return (
    <button
      type="button"
      aria-label="Вгору"
      tabIndex={showScrollTop ? 0 : -1}
      aria-hidden={!showScrollTop}
      onClick={() => window.scrollTo({ top: 0, behavior: preferredScrollBehavior() })}
      className={[
        "group relative isolate z-20 flex h-14 w-14 items-center justify-center overflow-hidden rounded-[18px] sm:h-[60px] sm:w-[60px] sm:rounded-[20px]",
        "border transition-[box-shadow,border-color,transform,opacity] duration-300 ease-out",
        "hover:scale-[1.018] active:scale-[0.97]",
        "focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-cyan-300/45",
        "border-cyan-100/25 shadow-[0_16px_38px_rgba(8,47,73,0.22)] hover:border-cyan-100/45 hover:shadow-[0_22px_46px_rgba(14,116,144,0.28)]",
        showScrollTop
          ? "opacity-100 translate-y-0 pointer-events-auto"
          : "opacity-0 translate-y-3 pointer-events-none",
      ].join(" ")}
    >
      <span className="pointer-events-none absolute inset-0 bg-[linear-gradient(145deg,#0f172a,#0369a1_52%,#14b8a6)]" />
      <span className="pointer-events-none absolute inset-x-2 top-1 h-5 rounded-full bg-gradient-to-b from-white/22 to-transparent" />
      <span className="relative z-10 flex items-center justify-center transition-transform duration-200 ease-out group-hover:scale-[1.08]">
        <ChevronUp
          className="text-white drop-shadow-[0_8px_18px_rgba(15,23,42,0.32)]"
          size={30}
          strokeWidth={2.4}
          aria-hidden="true"
        />
      </span>
    </button>
  );
}

export default function LayoutHost({ children }: LayoutHostProps) {
  const { user: firebaseUser } = useFirebaseAuthState();
  const [AdminChatPanelComponent, setAdminChatPanelComponent] =
    useState<ComponentType<AdminChatPanelComponentProps> | null>(null);
  const [TelegramChatComponent, setTelegramChatComponent] =
    useState<ComponentType<TelegramChatComponentProps> | null>(null);
  const [ChatButtonComponent, setChatButtonComponent] =
    useState<ComponentType<ChatButtonComponentProps> | null>(null);
  const [AccountRuntime, setAccountRuntime] =
    useState<ComponentType<LayoutAccountRuntimeProps> | null>(null);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [isAdminPanelOpen, setIsAdminPanelOpen] = useState(false);
  const [isAdminPanelPinned, setIsAdminPanelPinned] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [userUnreadCount, setUserUnreadCount] = useState(0);
  const [totalNotifications, setTotalNotifications] = useState(0);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  // Set by the editor's "Копіювати": the create form opens pre-filled.
  const [createPrefill, setCreatePrefill] = useState<ProductCreatePrefill | null>(null);
  const [isOverviewOpen, setIsOverviewOpen] = useState(false);
  const [adminNavigation, setAdminNavigation] = useState<AdminPanelNavigation | null>(null);
  const closeOverview = useCallback(() => setIsOverviewOpen(false), []);
  // The catalog editor (groups, producers) has its own floating button.
  const [isCatalogOpen, setIsCatalogOpen] = useState(false);
  const closeCatalog = useCallback(() => setIsCatalogOpen(false), []);
  const openAdminSection = useCallback((target: Omit<AdminPanelNavigation, "key">) => {
    setAdminNavigation(previous => ({ ...target, key: (previous?.key ?? 0) + 1 }));
    setIsOverviewOpen(false);
    setIsCatalogOpen(false);
    setIsAdminPanelOpen(true);
  }, []);
  const [productEditTarget, setProductEditTarget] = useState<ProductFullEditTarget | null>(null);
  const [prefillMessage, setPrefillMessage] = useState<string | null>(null);
  const [routeViewState, setRouteViewState] = useState<RouteViewState>({
    isEmbeddedProductView: false,
  });

  const router = useRouter();
  const pathnameValue = usePathname();
  const pathname = pathnameValue ?? "";
  const warmupStartedRef = useRef(false);
  const primaryRoutePrefetchStartedRef = useRef(false);
  const previousPathnameRef = useRef(pathname);
  const historyPathnameRef = useRef<string | null>(null);
  const adminPanelPathnameRef = useRef(pathname);
  const pageContentRef = useRef<HTMLElement | null>(null);
  const scrollTopSentinelRef = useRef<HTMLSpanElement | null>(null);
  const isDevelopment = process.env.NODE_ENV !== "production";
  const enableAggressiveWarmup =
    process.env.NEXT_PUBLIC_ENABLE_AGGRESSIVE_WARMUP === "1";
  const { isEmbeddedProductView } = routeViewState;
  const requestAccountRuntime = useCallback(() => {
    void import("./LayoutAccountRuntime")
      .then((module) => setAccountRuntime(() => module.default))
      .catch((error) => {
        console.error("Failed to load account runtime:", error);
      });
  }, []);
  const openChat = useCallback(() => {
    requestAccountRuntime();
    setIsChatOpen(true);
  }, [requestAccountRuntime]);
  const closeChat = useCallback(() => {
    setIsChatOpen(false);
  }, []);

  // Large homepage sections have decorative hover gradients and shadows. As
  // the page moves underneath a stationary pointer, those hovers can fire in
  // sequence and trigger expensive full-width paints during the wheel/touch
  // gesture. Expose a short-lived scrolling state so CSS can suspend only the
  // decorative effects while native scrolling remains entirely compositor-led.
  useEffect(() => {
    if (typeof window === "undefined") return;

    const root = document.documentElement;
    let endTimer: number | null = null;
    let scrolling = false;
    const supportsScrollEnd = "onscrollend" in window;

    const finishScroll = () => {
      if (endTimer !== null) window.clearTimeout(endTimer);
      endTimer = null;
      scrolling = false;
      root.classList.remove("is-scrolling");
    };

    const settleAfterScroll = () => {
      if (endTimer !== null) window.clearTimeout(endTimer);
      // Give the final compositor frame time to land before hover shadows and
      // clarity filters become eligible again under a stationary pointer.
      // Long enough to bridge the pauses between mouse-wheel bursts: every
      // toggle of this root class restyles a large part of the homepage, and
      // an 80 ms settle toggled it at each pause (a visible hitch per burst).
      endTimer = window.setTimeout(finishScroll, SCROLL_SETTLE_MS);
    };

    const beginScroll = () => {
      if (!scrolling) {
        scrolling = true;
        root.classList.add("is-scrolling");
      }
    };

    const handleScroll = () => {
      beginScroll();
      // Modern browsers expose one native event at the end of the gesture, so
      // avoid creating/cancelling a timer on every compositor scroll tick.
      if (supportsScrollEnd) {
        // Cancel the intent-only cleanup once a real scroll begins. Native
        // scrollend now owns cleanup, avoiding remove/re-add flicker during a
        // long momentum gesture.
        if (endTimer !== null) window.clearTimeout(endTimer);
        endTimer = null;
        return;
      }
      if (endTimer !== null) window.clearTimeout(endTimer);
      endTimer = window.setTimeout(finishScroll, SCROLL_SETTLE_MS);
    };

    // wheel/touchmove fires before the browser applies the next scroll delta.
    // Arming the lightweight CSS state here prevents one expensive first frame
    // from slipping through — especially visible on battery-throttled Macs.
    const handleScrollIntent = (event: WheelEvent | TouchEvent) => {
      if (event instanceof WheelEvent && (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) return;
      // Inner panels own their scroll. Do not restyle the entire underlying
      // page or pause its background work while an editor/dropdown moves.
      if (event.target instanceof Element && event.target.closest("[role='dialog'],.app-panel-scroll,.product-editor-body")) return;
      beginScroll();
      if (endTimer !== null) window.clearTimeout(endTimer);
      // Native scrollend remains the primary signal. This longer timer only
      // cleans up wheel/touch intent at a scroll boundary where no scroll (and
      // therefore no scrollend) is emitted, so the class cannot get stuck.
      endTimer = window.setTimeout(finishScroll, supportsScrollEnd ? 1_200 : SCROLL_SETTLE_MS);
    };

    window.addEventListener("wheel", handleScrollIntent, { passive: true });
    window.addEventListener("touchmove", handleScrollIntent, { passive: true });
    window.addEventListener("scroll", handleScroll, { passive: true });
    if (supportsScrollEnd) {
      window.addEventListener("scrollend", settleAfterScroll, { passive: true });
    }
    return () => {
      window.removeEventListener("wheel", handleScrollIntent);
      window.removeEventListener("touchmove", handleScrollIntent);
      window.removeEventListener("scroll", handleScroll);
      if (supportsScrollEnd) window.removeEventListener("scrollend", settleAfterScroll);
      if (endTimer !== null) window.clearTimeout(endTimer);
      root.classList.remove("is-scrolling");
    };
  }, []);

  useEffect(() => {
    try {
      const uid = localStorage.getItem("user_id");
      if (uid) {
        if (localStorage.getItem(`partson:isAdmin:${uid}`) === "1") {
          setIsAdmin(true);
        }
      }
    } catch {}
  }, []);

  const syncRouteViewState = useCallback((nextState: RouteViewState) => {
    setRouteViewState((currentState) => {
      if (
        currentState.isEmbeddedProductView === nextState.isEmbeddedProductView
      ) {
        return currentState;
      }

      return nextState;
    });
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || AccountRuntime) return;

    let timeoutId: number | null = null;
    let idleId: number | null = null;

    // Guest homepage visits do not need Firestore for rendering. Chat opens
    // it explicitly through openChat(); returning users get the cached role
    // shell immediately and verify it only when the browser is genuinely idle.
    const isLikelyLoggedIn = (() => {
      try {
        return Boolean(
          localStorage.getItem("user_id") ||
            sessionStorage.getItem(GOOGLE_REDIRECT_PENDING_KEY) === "1"
        );
      } catch {
        return false;
      }
    })();
    if (!isLikelyLoggedIn) return;

    const triggerDepsLoad = () => {
      if (document.documentElement.classList.contains("is-scrolling")) {
        timeoutId = window.setTimeout(triggerDepsLoad, 240);
        return;
      }
      requestAccountRuntime();
    };

    if (typeof window.requestIdleCallback === "function") {
      idleId = window.requestIdleCallback(triggerDepsLoad, {
        timeout: pathname === "/" ? 4_500 : 2_200,
      });
    } else {
      timeoutId = window.setTimeout(
        triggerDepsLoad,
        pathname === "/" ? 2_200 : 900
      );
    }

    return () => {
      if (timeoutId != null) window.clearTimeout(timeoutId);
      if (idleId != null) window.cancelIdleCallback?.(idleId);
    };
  }, [AccountRuntime, pathname, requestAccountRuntime]);

  // A guest can become authenticated after the initial scheduling effect has
  // intentionally opted out. At that point the login action is complete, so
  // load the role/chat data directly instead of waiting for another page load.
  useEffect(() => {
    if (!firebaseUser || AccountRuntime) return;
    requestAccountRuntime();
  }, [AccountRuntime, firebaseUser, requestAccountRuntime]);

  useEffect(() => {
    if (typeof window === "undefined" || ChatButtonComponent) return;

    let cancelled = false;
    const loadChatButton = () => {
      void import("./ChatButton")
        .then((module) => {
          if (!cancelled) {
            startTransition(() => setChatButtonComponent(() => module.default));
          }
        })
        .catch((error) => {
          console.error("Failed to load chat button chunk:", error);
        });
    };

    let timeoutId: number | null = null;
    let cancelChatButtonTask: (() => void) | null = null;
    const triggerChatButtonLoad = (event?: Event) => {
      if (event?.type === "click" && isNavigationClick(event)) {
        return;
      }
      window.removeEventListener("click", triggerChatButtonLoad);
      window.removeEventListener("keydown", triggerChatButtonLoad);
      if (timeoutId != null) window.clearTimeout(timeoutId);
      // An unrelated first click should paint before optional chat UI mounts.
      cancelChatButtonTask = scheduleBackgroundTask(loadChatButton);
    };

    window.addEventListener("click", triggerChatButtonLoad, {
      once: true,
      passive: true,
    });
    window.addEventListener("keydown", triggerChatButtonLoad, { once: true });

    // The lightweight fallback button is already interactive. On the home
    // page keep the decorative chat-button chunk out of the initial loading
    // window unless the visitor interacts first.
    timeoutId = window.setTimeout(
      triggerChatButtonLoad,
      pathname === "/" ? 15000 : 5000
    );

    return () => {
      cancelled = true;
      window.removeEventListener("click", triggerChatButtonLoad);
      window.removeEventListener("keydown", triggerChatButtonLoad);
      if (timeoutId != null) window.clearTimeout(timeoutId);
      cancelChatButtonTask?.();
    };
  }, [ChatButtonComponent, pathname]);

  useEffect(() => {
    syncRouteViewState({
      isEmbeddedProductView: false,
    });
  }, [pathname, syncRouteViewState]);

  useEffect(() => {
    const rememberTraversal = () => {
      historyPathnameRef.current = window.location.pathname;
      markHistoryScroll();
    };
    window.addEventListener("popstate", rememberTraversal, { capture: true });
    return () => {
      window.removeEventListener("popstate", rememberTraversal, { capture: true });
      clearHistoryScroll();
    };
  }, []);

  // Fresh pages start at the top. Back/Forward and cross-page anchors retain
  // Next's own destination; a second forced reset used to undo restoration.
  useEffect(() => {
    if (typeof window === "undefined") return;

    const previousPathname = previousPathnameRef.current;
    previousPathnameRef.current = pathname;

    if (previousPathname === pathname) return;
    const restoringHistory = historyPathnameRef.current === pathname;
    historyPathnameRef.current = null;
    clearHistoryScroll();
    if (restoringHistory || window.location.hash || pathname === "/katalog") return;

    let secondFrameId: number | null = null;
    const firstFrameId = window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });

      secondFrameId = window.requestAnimationFrame(() => {
        window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      });
    });

    return () => {
      window.cancelAnimationFrame(firstFrameId);
      if (secondFrameId != null) {
        window.cancelAnimationFrame(secondFrameId);
      }
    };
  }, [pathname]);

  useEffect(() => {
    const previousAdminPathname = adminPanelPathnameRef.current;
    adminPanelPathnameRef.current = pathname;
    if (previousAdminPathname === pathname) return;
    if (!isAdminPanelOpen || isAdminPanelPinned) return;
    setIsAdminPanelOpen(false);
  }, [isAdminPanelOpen, isAdminPanelPinned, pathname]);

  useEffect(() => {
    if (!isAdminPanelOpen || AdminChatPanelComponent) return;

    let cancelled = false;

    void loadDeferredUi(() => import("./AdminChatPanel"))
      .then((module) => {
        if (!cancelled) {
          setAdminChatPanelComponent(() => module.default);
        }
      })
      .catch((error) => {
        console.error("Failed to load admin chat panel chunk:", error);
      });

    return () => {
      cancelled = true;
    };
  }, [AdminChatPanelComponent, isAdminPanelOpen]);

  useEffect(() => {
    if (!isChatOpen || TelegramChatComponent) return;

    let cancelled = false;

    void loadDeferredUi(() => import("./TelegramChat"))
      .then((module) => {
        if (!cancelled) {
          setTelegramChatComponent(() => module.default);
        }
      })
      .catch((error) => {
        console.error("Failed to load telegram chat chunk:", error);
      });

    return () => {
      cancelled = true;
    };
  }, [TelegramChatComponent, isChatOpen]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const root = document.documentElement;
    const body = document.body;
    const mediaQuery = window.matchMedia("(max-width: 639px)");
    const overlaySelector = ".soft-modal-shell, .app-overlay-panel, .floating-dialog-shell";

    if (!mediaQuery.matches && !isChatOpen && !isAdminPanelOpen) {
      return;
    }

    const previousStyles = {
      htmlOverflow: root.style.overflow,
      htmlOverscroll: root.style.overscrollBehavior,
      bodyOverflow: body.style.overflow,
      bodyOverscroll: body.style.overscrollBehavior,
    };

    let isLocked = false;

    const getOverlayRoot = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return null;
      return target.closest(overlaySelector);
    };

    const handleTouchMove = (event: TouchEvent) => {
      if (!getOverlayRoot(event.target)) {
        event.preventDefault();
      }
    };

    const restoreBodyScroll = () => {
      if (!isLocked) return;

      root.style.overflow = previousStyles.htmlOverflow;
      root.style.overscrollBehavior = previousStyles.htmlOverscroll;
      body.style.overflow = previousStyles.bodyOverflow;
      body.style.overscrollBehavior = previousStyles.bodyOverscroll;
      // Only ever attached while actually locked (see lockBodyScroll) — a
      // non-passive touchmove listener disables the browser's scroll
      // fast-path for every touch gesture on the page while it's registered,
      // not just ones inside the locked overlay. Previously this stayed
      // attached for the component's whole lifetime on any mobile viewport,
      // degrading touch-scroll smoothness on every page even with no modal
      // open at all.
      document.removeEventListener("touchmove", handleTouchMove);
      isLocked = false;
    };

    const lockBodyScroll = () => {
      if (isLocked) return;

      root.style.overflow = "hidden";
      root.style.overscrollBehavior = "none";
      body.style.overflow = "hidden";
      body.style.overscrollBehavior = "none";
      document.addEventListener("touchmove", handleTouchMove, { passive: false });
      isLocked = true;
    };

    const syncOverlayScrollLock = () => {
      const hasModalOverlay =
        Boolean(document.querySelector(overlaySelector)) ||
        isChatOpen ||
        isAdminPanelOpen;

      if (mediaQuery.matches && hasModalOverlay) {
        lockBodyScroll();
        return;
      }

      restoreBodyScroll();
    };

    // Coalesce into at most one check per animation frame. Only DOM additions
    // and removals can mount/unmount an overlay. Observing class/style changes
    // here also watched every virtualized catalog row and every image fade,
    // scheduling full-document querySelector calls during active scrolling.
    let syncRaf = 0;
    const scheduleSync = () => {
      if (syncRaf) return;
      syncRaf = window.requestAnimationFrame(() => {
        syncRaf = 0;
        syncOverlayScrollLock();
      });
    };

    const observer = new MutationObserver(() => {
      scheduleSync();
    });

    observer.observe(body, {
      childList: true,
      subtree: true,
    });

    const handleViewportChange = () => {
      syncOverlayScrollLock();
    };

    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleViewportChange);
    } else {
      mediaQuery.addListener(handleViewportChange);
    }

    window.addEventListener("resize", handleViewportChange);
    syncOverlayScrollLock();

    return () => {
      observer.disconnect();
      if (syncRaf) window.cancelAnimationFrame(syncRaf);
      window.removeEventListener("resize", handleViewportChange);
      if (typeof mediaQuery.removeEventListener === "function") {
        mediaQuery.removeEventListener("change", handleViewportChange);
      } else {
        mediaQuery.removeListener(handleViewportChange);
      }
      restoreBodyScroll();
    };
  }, [isAdminPanelOpen, isChatOpen]);

  // Speculative route downloads must follow the current page's resources.
  // SmartLink still warms individual destinations on pointer/focus intent.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (pathname === "/") return;
    if (!enableAggressiveWarmup) return;
    if (primaryRoutePrefetchStartedRef.current) return;
    if (shouldUseLightNetworkWarmup()) return;
    primaryRoutePrefetchStartedRef.current = true;

    let didWarmRoutes = false;
    const cancelWarmup = scheduleBackgroundTask(
      () => {
        if (shouldUseLightNetworkWarmup()) return;
        didWarmRoutes = true;
        PRIMARY_WARMUP_ROUTES
          .filter((route) => route !== pathname)
          .slice(0, 3)
          .forEach((route) => prefetchRoute(router, route, "auto"));
      },
      { delayMs: pathname === "/" ? 3200 : 1500, idleTimeoutMs: 4000 }
    );

    return () => {
      cancelWarmup();
      if (!didWarmRoutes) {
        primaryRoutePrefetchStartedRef.current = false;
      }
    };
  }, [enableAggressiveWarmup, pathname, router]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (warmupStartedRef.current) return;
    warmupStartedRef.current = true;

    // The homepage already loads its interactive sections as they approach
    // the viewport. Global route/chunk warmup here used to compete with the
    // hero, fonts and category data during the first load.
    if (pathname === "/" || !enableAggressiveWarmup) return;

    const shouldUseLightWarmup = shouldUseLightNetworkWarmup();
    const hasFreshGetProdCache = () => {
      try {
        const raw = window.sessionStorage.getItem(CATALOG_PRODUCTS_CACHE_KEY);
        if (!raw) return false;
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.length > 0;
        if (!parsed || typeof parsed !== "object") return false;
        const record = parsed as { t?: unknown; v?: unknown };
        if (
          typeof record.t === "number" &&
          Date.now() - record.t > CATALOG_PRODUCTS_CACHE_TTL_MS
        ) {
          window.sessionStorage.removeItem(CATALOG_PRODUCTS_CACHE_KEY);
          return false;
        }
        return record.v != null;
      } catch {
        return false;
      }
    };

    const preloadCriticalChunks = () => {
      try {
        void import("./Data");
      } catch {}
      try {
        void import("./filtrtion");
      } catch {}
      // Header windows warm on pointer, focus or touch intent. Importing
      // them here would also fetch their deferred CSS during guest startup.
    };

    const preloadAllChunks = () => {
      preloadCriticalChunks();
      try {
        void loadDeferredUi(() => import("./Order")).catch(() => undefined);
      } catch {}
      try {
        void import("./tovar");
      } catch {}
    };

    let routesWarmed = false;
    const warmRoutes = async () => {
      if (routesWarmed) return;
      routesWarmed = true;

      const warm = async (path: string) => {
        let timer: number | undefined;
        try {
          await Promise.race([
            fetch(path),
            new Promise<void>((resolve) => {
              timer = window.setTimeout(resolve, 30000);
            }),
          ]);
        } catch {
        } finally {
          if (timer != null) window.clearTimeout(timer);
        }
      };

      await warm("/inform/about");
      void warm("/katalog");
    };

    type RequestIdleCallback = (cb: () => void, opts?: { timeout: number }) => number;
    const idle = (window as Window & { requestIdleCallback?: RequestIdleCallback })
      .requestIdleCallback;

    const runWarmup = async () => {
      if (document.visibilityState === "hidden") return;

      preloadCriticalChunks();

      if (enableAggressiveWarmup) {
        preloadAllChunks();
        void warmRoutes();
        if (!isDevelopment) {
          try {
            void fetch("/api/preload").catch(() => {});
          } catch {}
        }
      }

      try {
        const shouldSkipGetProdWarmup =
          !hasFreshGetProdCache() && window.location?.pathname === "/";

        if (
          enableAggressiveWarmup &&
          !shouldSkipGetProdWarmup &&
          !hasFreshGetProdCache()
        ) {
          const res = await fetchCatalogTree();

          if (res.ok) {
            const raw = await res.json();
            try {
              window.sessionStorage.setItem(
                CATALOG_PRODUCTS_CACHE_KEY,
                JSON.stringify({ t: Date.now(), v: raw })
              );
            } catch {}
            try {
              window.localStorage.setItem(
                CATALOG_PRODUCTS_CACHE_KEY,
                JSON.stringify({ t: Date.now(), v: raw })
              );
            } catch {}
          }
        }
      } catch {}

      try {
        let selectedCars: string[] = [];
        try {
          const raw = window.localStorage.getItem("partson:selectedCars");
          const parsed = raw ? JSON.parse(raw) : null;
          if (Array.isArray(parsed)) {
            selectedCars = parsed
              .filter((c) => typeof c === "string")
              .map((c: string) => c.trim())
              .filter(Boolean)
              .sort();
          }
        } catch {}

        const body: Record<string, unknown> = {
          page: 1,
          limit: 12,
          selectedCars,
          selectedCategories: [],
          searchQuery: "",
          searchFilter: "all",
          group: "",
          subcategory: "",
          producer: "",
          sortOrder: "none",
        };

        const cacheKey = JSON.stringify({
          endpoint: CATALOG_PAGE_CACHE_VERSION,
          page: 1,
          limit: 12,
          cursor: "",
          cursorField: "",
          q: "",
          filter: "all",
          cars: selectedCars,
          cats: [],
          group: null,
          subcat: null,
          producer: null,
          hierarchy: false,
          sort: "none",
          pricedOnly: false,
          priceFrom: null,
          priceTo: null,
          inStock: false,
        });

        try {
          if (window.sessionStorage.getItem(cacheKey)) return;
        } catch {}

        const res = await fetch("/api/catalog-page", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });

        if (!res.ok) return;
        const result = await res.json();

        try {
          const now = Date.now();
          window.sessionStorage.setItem(
            cacheKey,
            JSON.stringify({ ...result, t: now, expiresAt: now + 1000 * 60 * 4 })
          );
        } catch {}

        // No price warm-up here: /api/proxy?endpoint=prices is uncached
        // (no-store, cacheTtlMs 0), so warming only sent 4–8 extra 1C
        // requests per session whose answers were thrown away.
      } catch {}
    };

    let timerId: number | null = null;
    let idleId: number | null = null;
    let initialWarmupFrameId: number | null = null;
    let warmRoutesTimer: number | null = null;
    let preloadAllTimer: number | null = null;
    let loadListener: (() => void) | null = null;

    if (!shouldUseLightWarmup) {
      initialWarmupFrameId = window.requestAnimationFrame(() => {
        preloadCriticalChunks();
        if (enableAggressiveWarmup) {
          warmRoutesTimer = window.setTimeout(() => void warmRoutes(), 1800);
        }
      });
    }

    const scheduleWarmup = () => {
      if (shouldUseLightWarmup) return;

      if (enableAggressiveWarmup) {
        preloadAllTimer = window.setTimeout(preloadAllChunks, 4200);
      }

      if (typeof idle === "function") {
        idleId = idle(() => void runWarmup(), { timeout: 5200 });
      } else {
        timerId = window.setTimeout(() => void runWarmup(), 2500);
      }
    };

    if (document.readyState === "complete") {
      scheduleWarmup();
    } else {
      const handleLoad = () => scheduleWarmup();
      window.addEventListener("load", handleLoad, { once: true });
      loadListener = handleLoad;
    }

    return () => {
      if (loadListener) {
        window.removeEventListener("load", loadListener);
      }
      if (initialWarmupFrameId != null) window.cancelAnimationFrame(initialWarmupFrameId);
      if (warmRoutesTimer != null) window.clearTimeout(warmRoutesTimer);
      if (preloadAllTimer != null) window.clearTimeout(preloadAllTimer);
      if (timerId != null) window.clearTimeout(timerId);
      if (idleId != null && "cancelIdleCallback" in window) {
        (
          window as Window & { cancelIdleCallback?: (id: number) => void }
        ).cancelIdleCallback?.(idleId);
      }
    };
  }, [enableAggressiveWarmup, isDevelopment, pathname, router]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleOpenChat = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail.trim()) {
        setPrefillMessage(detail);
      }
      openChat();
    };

    window.addEventListener("openChatWithMessage", handleOpenChat as EventListener);

    return () => {
      window.removeEventListener("openChatWithMessage", handleOpenChat as EventListener);
    };
  }, [openChat]);

  // ProductPageAdminEditPanel's "full edit" trigger dispatches this instead
  // of holding the modal itself — mounted here (like ProductCreateModal
  // above), it survives client-side navigation away from the product page
  // the edit was opened from, instead of unmounting with it.
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleOpenProductEdit = (event: Event) => {
      const detail = (event as CustomEvent<ProductFullEditTarget>).detail;
      if (detail && typeof detail.code === "string") {
        setProductEditTarget(detail);
      }
    };

    // ProductFullEditModal's "Копіювати": swap the editor for the create
    // form filled with the product's data.
    const handleOpenProductCopy = (event: Event) => {
      const detail = (event as CustomEvent<ProductCreatePrefill>).detail;
      if (!detail || typeof detail.sourceCode !== "string") return;
      setProductEditTarget(null);
      setCreatePrefill(detail);
      setIsCreateModalOpen(true);
    };

    window.addEventListener("partson:open-product-edit", handleOpenProductEdit as EventListener);
    window.addEventListener("partson:open-product-copy", handleOpenProductCopy as EventListener);

    return () => {
      window.removeEventListener("partson:open-product-edit", handleOpenProductEdit as EventListener);
      window.removeEventListener("partson:open-product-copy", handleOpenProductCopy as EventListener);
    };
  }, []);

  const renderBadge = (count: number) => {
    if (count <= 0) return null;
    const displayCount = count > 99 ? "99+" : count;

    return (
      <span className="absolute -top-1 -right-1 flex min-w-[24px] items-center justify-center rounded-full border-2 border-white bg-red-600 px-1.5 text-xs font-bold text-white h-6">
        {displayCount}
      </span>
    );
  };

  return (
    <div className="site-layout-shell">
      <span
        ref={scrollTopSentinelRef}
        data-page-top-sentinel
        className="pointer-events-none absolute left-0 top-0 h-[25px] w-px"
        aria-hidden="true"
      />
      <Suspense fallback={null}>
        <RouteViewStateSync pathname={pathname} onChange={syncRouteViewState} />
      </Suspense>

      {AccountRuntime && (
        <AccountRuntime
          isAdmin={isAdmin}
          setIsAdmin={setIsAdmin}
          setUserUnreadCount={setUserUnreadCount}
          setTotalNotifications={setTotalNotifications}
        />
      )}

      <NavigationProgress />
      <ScrollPerformanceGuard />
      <PageScrollMotion rootRef={pageContentRef} />
      {!isEmbeddedProductView && (pathname === "/" || pathname === "/katalog") && <PullToRefresh key={pathname} contentRef={pageContentRef} dark={pathname === "/"} />}

      {!isEmbeddedProductView && (
        <div className="fixed top-0 left-0 right-0 z-50 h-[var(--header-height,4rem)]">
          <PageHeader pathname={pathname} sentinelRef={scrollTopSentinelRef} />
        </div>
      )}

      <main
        ref={pageContentRef}
        // The header offset follows the rendered page, not the pathname: the
        // pathname and the new content commit in different frames, so a
        // pathname-driven offset shifted the whole page by the header height
        // between the catalog and the hero pages (see .site-main in globals.css).
        className={isEmbeddedProductView ? "min-h-screen" : "site-main min-h-screen"}
      >
        <PageTransition>
          {children}
        </PageTransition>
      </main>

      {!isEmbeddedProductView && (
        <div className="site-floating-actions fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] right-[max(0.75rem,env(safe-area-inset-right))] z-50 flex flex-col items-end gap-2 sm:bottom-6 sm:right-6 sm:gap-4 lg:right-7">
          <div className="site-floating-rail flex flex-col items-end gap-2 sm:gap-3">
            <ScrollToTopButton sentinelRef={scrollTopSentinelRef} />

            <div className="flex flex-col items-center gap-2 sm:gap-3">
              {isAdmin && !isAdminPanelOpen && !pathname.startsWith("/admin/zmina") && (
                <a
                  href="/admin/zmina"
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                    event.preventDefault();
                    router.push("/admin/zmina");
                  }}
                  aria-label="Зміна: продаж, прихід, списання, штрихкоди"
                  title="Зміна: продаж, прихід, списання, штрихкоди"
                  className="admin-shift-trigger"
                >
                  <ScanBarcode size={23} strokeWidth={2.2} aria-hidden="true" />
                </a>
              )}
              {isAdmin && !isAdminPanelOpen && (
                <button
                  type="button"
                  data-admin-overlay
                  onClick={() => setIsOverviewOpen(open => !open)}
                  aria-label="Огляд магазину"
                  aria-expanded={isOverviewOpen}
                  aria-controls="admin-overview-window"
                  title="Огляд магазину: продажі, замовлення, каталог"
                  className="admin-overview-trigger"
                >
                  <ChartNoAxesCombined size={24} strokeWidth={2.2} aria-hidden="true" />
                </button>
              )}
              {isAdmin && !isAdminPanelOpen && (
                <>
                  <button
                    type="button"
                    onClick={() => { setCreatePrefill(null); setIsCreateModalOpen(true); }}
                    aria-label="Додати товар"
                    title="Додати товар"
                    className="group relative isolate z-20 flex h-11 w-11 items-center justify-center overflow-hidden rounded-[15px] border border-violet-200/40 bg-[linear-gradient(145deg,#581c87,#7c3aed_55%,#a855f7)] text-white shadow-[0_12px_26px_rgba(124,58,237,0.30)] transition-[transform,border-color,box-shadow,filter] duration-200 hover:border-violet-100/75 hover:brightness-110 hover:shadow-[0_17px_34px_rgba(124,58,237,0.40)] active:scale-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-violet-300/45 sm:h-12 sm:w-12 sm:rounded-[16px]"
                  >
                    <span className="pointer-events-none absolute inset-x-2 top-1 h-4 rounded-full bg-gradient-to-b from-white/25 to-transparent" />
                    <Plus size={23} strokeWidth={2.6} className="relative transition-transform duration-200 group-hover:rotate-90 group-hover:scale-110" aria-hidden="true" />
                  </button>
                  {!isCatalogOpen && (
                    <button
                      type="button"
                      onClick={() => setIsCatalogOpen(true)}
                      aria-label="Каталог: групи та виробники"
                      title="Каталог: групи та виробники"
                      className="group relative isolate z-20 flex h-11 w-11 items-center justify-center overflow-hidden rounded-[15px] border border-emerald-200/40 bg-[linear-gradient(145deg,#064e3b,#059669_55%,#14b8a6)] text-white shadow-[0_12px_26px_rgba(5,150,105,0.30)] transition-[transform,border-color,box-shadow,filter] duration-200 hover:border-emerald-100/75 hover:brightness-110 hover:shadow-[0_17px_34px_rgba(5,150,105,0.40)] active:scale-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-300/45 sm:h-12 sm:w-12 sm:rounded-[16px]"
                    >
                      <span className="pointer-events-none absolute inset-x-2 top-1 h-4 rounded-full bg-gradient-to-b from-white/25 to-transparent" />
                      <FolderTree size={21} strokeWidth={2.3} className="relative transition-transform duration-200 group-hover:scale-110" aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => { setIsCatalogOpen(false); setIsAdminPanelOpen(true); }}
                    aria-label="Відкрити адмін-панель"
                    title="Адмін-панель"
                    className="group relative isolate z-20 flex h-14 w-14 items-center justify-center overflow-visible rounded-[18px] border border-indigo-200/35 bg-[linear-gradient(145deg,#312e81,#4f46e5_55%,#0ea5e9)] text-white shadow-[0_14px_30px_rgba(67,56,202,0.28)] transition-[transform,border-color,box-shadow,filter] duration-200 hover:border-indigo-100/70 hover:brightness-110 hover:shadow-[0_20px_38px_rgba(67,56,202,0.38)] active:scale-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-indigo-300/45 sm:h-[60px] sm:w-[60px] sm:rounded-[20px]"
                  >
                    <span className="pointer-events-none absolute inset-x-2 top-1 h-5 rounded-full bg-gradient-to-b from-white/22 to-transparent" />
                    <Shield size={25} strokeWidth={2.2} className="relative transition-transform duration-200 group-hover:scale-110" aria-hidden="true" />
                    {renderBadge(totalNotifications)}
                  </button>
                </>
              )}

              {!isChatOpen && ChatButtonComponent ? (
                <ChatButtonComponent onClick={openChat} unreadCount={userUnreadCount} />
              ) : !isChatOpen ? (
                <button
                  type="button"
                  onClick={openChat}
                  aria-label="Відкрити чат"
                  className="relative z-20 inline-flex h-14 w-14 items-center justify-center rounded-[18px] border border-sky-200/30 bg-[linear-gradient(145deg,#0f172a,#1d4ed8_52%,#0ea5e9)] text-white shadow-[0_14px_30px_rgba(14,116,144,0.28)] transition-[filter,box-shadow,transform] duration-200 ease-out hover:brightness-110 hover:shadow-[0_20px_38px_rgba(14,116,144,0.38)] active:scale-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-cyan-300/45 sm:h-[60px] sm:w-[60px] sm:rounded-[20px]"
                >
                  <MessageCircle size={27} strokeWidth={2.2} aria-hidden="true" />
                  {renderBadge(userUnreadCount)}
                </button>
              ) : null}
            </div>
          </div>

          {isAdmin && AdminChatPanelComponent && (
            <AdminChatPanelComponent
              isOpen={isAdminPanelOpen}
              navigation={adminNavigation}
              isPinned={isAdminPanelPinned}
              onClose={() => setIsAdminPanelOpen(false)}
              onPinnedChange={setIsAdminPanelPinned}
              onNotificationCountChange={(count) => setTotalNotifications(count)}
            />
          )}
        </div>
      )}

      {!isEmbeddedProductView && isChatOpen && TelegramChatComponent && (
        <TelegramChatComponent
          isOpen={isChatOpen}
          onClose={closeChat}
          prefillMessage={prefillMessage}
          onPrefillSent={() => setPrefillMessage(null)}
        />
      )}

      {isAdmin && isCatalogOpen && <AdminCatalogWindow onClose={closeCatalog} />}

      {isAdmin && isOverviewOpen && <AdminOverviewWindow
        onClose={closeOverview}
        onOpenOrder={(orderId, phone) => openAdminSection({ tab: "orders", orderId, phone })}
        onOpenCalls={() => openAdminSection({ tab: "calls" })}
      />}

      {isAdmin && isCreateModalOpen && (
        <ProductCreateModal
          isOpen={isCreateModalOpen}
          prefill={createPrefill}
          onClose={() => { setIsCreateModalOpen(false); setCreatePrefill(null); }}
        />
      )}

      {isAdmin && productEditTarget && (
        <ProductFullEditModal
          key={productEditTarget.code}
          isOpen
          onClose={() => setProductEditTarget(null)}
          {...productEditTarget}
        />
      )}

    </div>
  );
}
