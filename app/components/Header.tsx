'use client';

import React, { useState, useEffect, useRef, type ComponentType } from 'react';
import dynamic from 'next/dynamic';
import { loadDeferredUi } from "app/lib/deferred-stylesheet";
import {
  ShoppingCart, User, Menu, Info,
  List, Truck, CreditCard, MapPin, Users, Phone, Search, ShieldCheck, RotateCcw, Wrench,
  CarFront, Factory, Layers3, BookOpen, X, SlidersHorizontal, ChevronDown
} from 'lucide-react';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import type { User as FirebaseUser } from 'firebase/auth';
import { useCart } from 'app/context/CartContext';
import { useFirebaseAuthState } from 'app/lib/firebase-auth-state';
import { fetchPartnerStatus } from 'app/lib/partner-status-client';
import { preferredScrollBehavior } from 'app/lib/scroll-behavior';
import { consumePendingVinRequest } from 'app/lib/vin-request';
import SmartLink from 'app/components/SmartLink';
import { createPortal } from 'react-dom';

import { loadAccountInfoModule, loadAuthModalModule } from "app/lib/auth-modal-loader";

type ContactComponentProps = {
  onClose: () => void;
};

type OrderComponentProps = {
  onClose: () => void;
};

type AuthModalComponentProps = {
  isOpen: boolean;
  user: FirebaseUser | null;
  initialMode?: 'login' | 'register';
  initialAccountTab?: 'profile' | 'vins' | 'security' | null;
  onClose: () => void;
};

type SearchBarComponentProps = {
  onSearch: (
    searchQuery: string,
    filterBy: 'all' | 'article' | 'name' | 'code' | 'producer' | 'description'
  ) => void;
};

// Server-rendered stand-in for the desktop search bar: the same frame, red
// "Пошук" action, placeholder and filter trigger as Search.tsx's resting
// state, so the header is complete in the first paint instead of showing a
// grey block until the client chunk mounts. Purely visual (the real bar
// replaces it right after hydration); keep it in sync with Search.tsx.
const SearchBarShell = () => (
  <div className="relative w-full max-w-full" aria-hidden="true">
    <div className="font-ui relative isolate flex h-11 w-full items-center overflow-hidden rounded-[16px] border border-white/25 bg-[image:linear-gradient(180deg,rgba(30,45,72,0.94)_0%,rgba(12,24,48,0.96)_100%)] shadow-[0_9px_22px_rgba(2,6,23,0.38),0_3px_7px_rgba(2,6,23,0.30),inset_0_1px_0_rgba(255,255,255,0.14),inset_0_-1px_0_rgba(2,6,23,0.66)]">
      <span className="relative flex min-w-10 self-stretch shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-l-[15px] border-r border-rose-200/25 bg-[image:linear-gradient(145deg,#fb7185_0%,#e11d48_42%,#9f1239_100%)] px-3 text-white [text-shadow:0_1px_2px_rgba(76,5,25,0.7)] shadow-[inset_0_1px_0_rgba(255,255,255,0.34),inset_0_-3px_5px_rgba(76,5,25,0.34),4px_0_12px_rgba(225,29,72,0.18)] sm:min-w-20 sm:px-3.5">
        <Search size={15} strokeWidth={2.5} className="relative" />
        <span className="relative hidden text-[11.5px] font-bold tracking-[0.05em] sm:inline">Пошук</span>
      </span>
      <span className="font-ui flex min-w-0 self-stretch flex-1 items-center bg-[image:linear-gradient(180deg,rgba(255,255,255,0.025),transparent_45%,rgba(2,6,23,0.10))] px-3 text-[13px] text-slate-400/75">
        Назва, артикул, код...
      </span>
      <span className="flex min-w-10 self-stretch shrink-0 items-center justify-center gap-1 border-l border-white/12 bg-[image:linear-gradient(180deg,rgba(255,255,255,0.07),rgba(255,255,255,0.015))] px-2.5 text-slate-300 sm:min-w-12">
        <SlidersHorizontal size={13} strokeWidth={2} />
        <ChevronDown size={10} strokeWidth={2.5} />
      </span>
    </div>
  </div>
);

const loadSearchBar = () => import('./Search');
// Desktop shows the bar in the header: start fetching its chunk as soon as
// this module evaluates, instead of after hydration and a matchMedia effect.
if (typeof window !== 'undefined' && window.matchMedia?.('(min-width: 1024px)').matches) {
  void loadSearchBar().catch(() => undefined);
}

const SearchBar = dynamic<SearchBarComponentProps>(loadSearchBar, {
  ssr: false,
  loading: () => <SearchBarShell />,
});

type HeaderProps = {
  transparentAtTop?: boolean;
};

// Was a flat vertical navy gradient with a static sheen overlay. Redesigned
// as a diagonal, glass-morphism style header with three soft color
// accents (sky-blue top-left, teal bottom-right, blue top-center) instead
// of one flat tone — reads as noticeably more contemporary while staying
// visually stable. The opaque layered surface deliberately avoids a fixed
// backdrop-filter, which is costly on Windows GPUs during vertical scroll.
const HEADER_BACKGROUND_LAYERS = [
  "linear-gradient(100deg, rgba(255,255,255,0.14) 0%, transparent 20%, transparent 80%, rgba(255,255,255,0.08) 100%)",
  "radial-gradient(ellipse 65% 140% at 6% -20%, rgba(56,189,248,0.36) 0%, transparent 55%)",
  "radial-gradient(ellipse 55% 130% at 96% 120%, rgba(45,212,191,0.28) 0%, transparent 55%)",
  "radial-gradient(ellipse 85% 90% at 50% -30%, rgba(37,99,235,0.24) 0%, transparent 62%)",
  "radial-gradient(ellipse 100% 60% at 50% 150%, rgba(59,130,246,0.16) 0%, transparent 60%)",
  "linear-gradient(120deg, rgba(22,32,56,0.80) 0%, rgba(30,42,68,0.82) 30%, rgba(26,54,88,0.84) 55%, rgba(28,40,66,0.82) 80%, rgba(22,32,56,0.80) 100%)",
].join(", ");

const Header: React.FC<HeaderProps> = ({ transparentAtTop = false }) => {
  const { cartItems } = useCart();
  const logoFallbackPath = '/partson-mark-v3.webp';
  const [hasMounted, setHasMounted] = useState(false);
  const [hasDesktopSearch, setHasDesktopSearch] = useState(false);
  const { user } = useFirebaseAuthState();

  const [activeMenu, setActiveMenu] = useState<string>('');
  const [showSearchModal, setShowSearchModal] = useState<boolean>(false);
  const [authInitialMode, setAuthInitialMode] = useState<'login' | 'register' | undefined>(
    undefined
  );
  const [authInitialTab, setAuthInitialTab] = useState<
    'profile' | 'vins' | 'security' | null
  >(null);
  const [modals, setModals] = useState({
    contact: false,
    order: false,
    auth: false,
    vin: false,
  });
  const [VinRequestComponent, setVinRequestComponent] =
    useState<ComponentType<ContactComponentProps & { mode: "vin" }> | null>(null);
  const [ContactComponent, setContactComponent] =
    useState<ComponentType<ContactComponentProps> | null>(null);
  const [OrderComponent, setOrderComponent] =
    useState<ComponentType<OrderComponentProps> | null>(null);
  const [AuthModalComponent, setAuthModalComponent] =
    useState<ComponentType<AuthModalComponentProps> | null>(null);
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null);
  const [windowLoadFailed, setWindowLoadFailed] = useState(false);
  const [windowLoadAttempt, setWindowLoadAttempt] = useState(0);
  const navRef = useRef<HTMLDivElement>(null);
  const searchModalRef = useRef<HTMLDivElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const pathname = usePathname() || "";
  const previousPathname = useRef(pathname);
  const preloadAuthModal = () => {
    if (user) void loadAccountInfoModule().catch(() => undefined);
    if (AuthModalComponent) return;
    void loadAuthModalModule().then((module) => {
      React.startTransition(() => setAuthModalComponent(() => module.default));
    }).catch(() => undefined);
  };

  // CLOSE MENUS ON CLICK OUTSIDE
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (navRef.current && !navRef.current.contains(event.target as Node)) {
        setActiveMenu('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (previousPathname.current === pathname) return;
    previousPathname.current = pathname;
    const frameId = window.requestAnimationFrame(() => {
      setActiveMenu('');
      setShowSearchModal(false);
      setModals({ contact: false, order: false, auth: false, vin: false });
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [pathname]);

  useEffect(() => {
    const handleCloseOverlays = () => {
      setActiveMenu('');
      setShowSearchModal(false);
      setModals({ contact: false, order: false, auth: false, vin: false });
      setAuthInitialTab(null);
    };

    window.addEventListener('closeOverlays', handleCloseOverlays);
    return () => window.removeEventListener('closeOverlays', handleCloseOverlays);
  }, []);

  useEffect(() => {
    const handleOpenOrder = () => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('closeExternalOverlays'));
      }
      setActiveMenu('');
      setShowSearchModal(false);
      setModals({ contact: false, order: true, auth: false, vin: false });
      setAuthInitialTab(null);
    };

    window.addEventListener('openOrderModal', handleOpenOrder);
    return () => window.removeEventListener('openOrderModal', handleOpenOrder);
  }, []);

  useEffect(() => {
    if (!showSearchModal) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (searchModalRef.current?.contains(target)) return;
      if (searchButtonRef.current?.contains(target)) return;
      setShowSearchModal(false);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [showSearchModal]);

  const resetOverlays = () => {
    setActiveMenu('');
    setModals({ contact: false, order: false, auth: false, vin: false });
    setAuthInitialMode(undefined);
    setAuthInitialTab(null);
  };

  const closeExternalOverlays = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('closeExternalOverlays'));
    }
  };

  const toggleMenu = (menu: string) => {
    closeExternalOverlays();
    setShowSearchModal(false);
    setModals({ contact: false, order: false, auth: false, vin: false });
    setAuthInitialTab(null);
    setActiveMenu(prev => (prev === menu ? '' : menu));
  };

  const toggleModal = (name: keyof typeof modals) => {
    setWindowLoadFailed(false);
    closeExternalOverlays();
    setShowSearchModal(false);
    const updateModal = () => setModals((prev) => {
      const next = { contact: false, order: false, auth: false, vin: false };
      return prev[name] ? next : { ...next, [name]: true };
    });
    if (name === 'auth') React.startTransition(updateModal);
    else updateModal();
    if (name === 'auth') {
      setAuthInitialMode(undefined);
      setAuthInitialTab(null);
    }
  };

  const toggleSearchModal = () => {
    setShowSearchModal((prev) => {
      if (!prev) {
        closeExternalOverlays();
        resetOverlays();
      }
      return !prev;
    });
  };

  const closeModal = (name: keyof typeof modals) => {
    setWindowLoadFailed(false);
    setModals(prev => ({ ...prev, [name]: false }));
    if (name === 'auth') {
      setAuthInitialMode(undefined);
      setAuthInitialTab(null);
    }
  };

  const handleLogoLoadError = (event: React.SyntheticEvent<HTMLImageElement>) => {
    const image = event.currentTarget;
    if (image.dataset.fallbackApplied === '1') return;
    image.dataset.fallbackApplied = '1';
    image.src = logoFallbackPath;
  };

  const preventLogoAssetInteraction = (
    event:
      | React.ClipboardEvent<HTMLElement>
      | React.DragEvent<HTMLElement>
      | React.MouseEvent<HTMLElement>
  ) => {
    event.preventDefault();
  };

  const handleBrandClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (pathname !== '/') return;
    event.preventDefault();
    if (window.scrollY > 0) {
      window.scrollTo({ top: 0, behavior: preferredScrollBehavior() });
    }
  };

  useEffect(() => {
    const handleOpenAccountVin = () => {
      consumePendingVinRequest();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('closeExternalOverlays'));
      }
      setActiveMenu('');
      setShowSearchModal(false);
      setAuthInitialTab('vins');
      setWindowLoadFailed(false);
      React.startTransition(() => setModals({ contact: false, order: false, auth: Boolean(user), vin: !user }));
    };

    window.addEventListener('openAccountVin', handleOpenAccountVin);
    if (consumePendingVinRequest()) handleOpenAccountVin();
    return () => window.removeEventListener('openAccountVin', handleOpenAccountVin);
  }, [user]);

  useEffect(() => {
    const handleOpenAuthModal = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          initialMode?: 'login' | 'register';
          initialAccountTab?: 'profile' | 'vins' | 'security' | null;
        }>
      ).detail;

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('closeExternalOverlays'));
      }

      setActiveMenu('');
      setShowSearchModal(false);
      setAuthInitialMode(detail?.initialMode ?? 'login');
      setAuthInitialTab(detail?.initialAccountTab ?? null);
      React.startTransition(() => setModals({ contact: false, order: false, auth: true, vin: false }));
    };

    window.addEventListener('openAuthModal', handleOpenAuthModal);
    return () => window.removeEventListener('openAuthModal', handleOpenAuthModal);
  }, []);

  useEffect(() => {
    const frameId = window.requestAnimationFrame(() => {
      setHasMounted(true);
      if (typeof document !== 'undefined') {
        setPortalRoot(document.body);
      }
    });

    return () => window.cancelAnimationFrame(frameId);
  }, []);

  useEffect(() => {
    // CSS hiding still mounts Search, downloads its chunk and runs its
    // effects. On mobile it is only needed when the search dialog opens.
    const desktopViewport = window.matchMedia('(min-width: 1024px)');
    const syncDesktopSearch = () => setHasDesktopSearch(desktopViewport.matches);
    syncDesktopSearch();
    desktopViewport.addEventListener('change', syncDesktopSearch);
    return () => desktopViewport.removeEventListener('change', syncDesktopSearch);
  }, []);

  useEffect(() => {
    if (!modals.contact || ContactComponent) return;

    let cancelled = false;
    void loadDeferredUi(() => import('./Contact')).then((module) => {
      if (!cancelled) {
        setContactComponent(() => module.default);
      }
    }).catch(() => { if (!cancelled) setWindowLoadFailed(true); });

    return () => {
      cancelled = true;
    };
  }, [ContactComponent, modals.contact, windowLoadAttempt]);

  useEffect(() => {
    if (!modals.order || OrderComponent) return;

    let cancelled = false;
    void loadDeferredUi(() => import('./Order')).then((module) => {
      if (!cancelled) {
        setOrderComponent(() => module.default);
      }
    }).catch(() => { if (!cancelled) setWindowLoadFailed(true); });

    return () => {
      cancelled = true;
    };
  }, [OrderComponent, modals.order, windowLoadAttempt]);

  useEffect(() => {
    if (!modals.auth || AuthModalComponent) return;

    let cancelled = false;
    void loadAuthModalModule().then((module) => {
      if (!cancelled) {
        React.startTransition(() => setAuthModalComponent(() => module.default));
      }
    }).catch(() => { if (!cancelled) setWindowLoadFailed(true); });

    return () => {
      cancelled = true;
    };
  }, [AuthModalComponent, modals.auth, windowLoadAttempt]);

  useEffect(() => {
    if (!modals.vin || VinRequestComponent) return;
    let cancelled = false;
    void loadDeferredUi(() => import('./zvyaz')).then(module => {
      if (!cancelled) setVinRequestComponent(() => module.default);
    }).catch(() => { if (!cancelled) setWindowLoadFailed(true); });
    return () => { cancelled = true; };
  }, [VinRequestComponent, modals.vin, windowLoadAttempt]);

  const prepareOrderWindow = () => {
    void loadDeferredUi(() => import('./Order')).catch(() => undefined);
    if (user) void fetchPartnerStatus(user).catch(() => undefined);
  };

  const renderPortal = (node: React.ReactNode) =>
    portalRoot ? createPortal(node, portalRoot) : null;
  const renderSearchBar = (onSearch: SearchBarComponentProps['onSearch']) => (
    <SearchBar onSearch={onSearch} />
  );
  const hasOverlayPortalOpen =
    Boolean(activeMenu) || showSearchModal || modals.contact || modals.order || modals.auth || modals.vin;

  // No backdrop-blur here: these buttons sit in the always-visible fixed
  // header, so backdrop-filter would run on every compositor frame the
  // header participates in for the entire time the page is scrollable —
  // not just while something is actually open. Chromium's macOS backend
  // handles that far worse than WebKit's native compositor (well-documented
  // Chrome-on-Mac backdrop-filter cost, not present in Safari), which is
  // exactly the "laggy in Chrome, fine in Safari" split reported for this
  // header. A flat, slightly more opaque fill reads the same visually
  // without needing a live blur.
  // Was a flat bg-white/[0.16] fill with a thin border — against the
  // busier, more colorful header gradient (see HEADER_BACKGROUND_LAYERS)
  // that read as washed out. A subtle diagonal glass gradient fill plus a
  // brighter border and bolder text give these buttons a defined edge
  // against the background instead of blending into it.
  const buttonBaseClass =
    'nav-action font-ui relative inline-flex h-11 w-11 shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 rounded-[14px] border border-white/[0.30] bg-[image:linear-gradient(150deg,rgba(255,255,255,0.18)_0%,rgba(255,255,255,0.05)_100%)] text-[10px] font-bold tracking-[0.01em] text-white [text-shadow:0_1px_3px_rgba(0,0,0,0.45)] shadow-[0_2px_10px_rgba(0,0,0,0.30),inset_0_1px_0_rgba(255,255,255,0.24)] transition-[background-color,border-color,color,box-shadow] duration-200 whitespace-nowrap hover:border-sky-300/65 hover:text-sky-100 hover:shadow-[0_6px_18px_rgba(14,165,233,0.28),0_2px_8px_rgba(0,0,0,0.22),inset_0_1px_0_rgba(125,211,252,0.28)] active:shadow-[0_1px_3px_rgba(0,0,0,0.22)] sm:h-auto sm:w-auto sm:rounded-[16px] sm:px-3.5 sm:py-2.5 sm:text-[13px] touch-manipulation';

  const rightActionBaseClass =
    'nav-action font-ui relative inline-flex h-11 w-11 shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 rounded-[14px] border border-white/[0.30] bg-[image:linear-gradient(150deg,rgba(255,255,255,0.18)_0%,rgba(255,255,255,0.05)_100%)] text-[10px] font-bold tracking-[0.01em] text-white [text-shadow:0_1px_3px_rgba(0,0,0,0.45)] shadow-[0_2px_10px_rgba(0,0,0,0.30),inset_0_1px_0_rgba(255,255,255,0.24)] transition-[background-color,border-color,color,box-shadow] duration-200 ease-out whitespace-nowrap hover:border-sky-300/55 hover:text-sky-100 hover:shadow-[0_5px_15px_rgba(14,165,233,0.22),0_2px_7px_rgba(0,0,0,0.20),inset_0_1px_0_rgba(125,211,252,0.24)] active:duration-150 active:shadow-[0_1px_3px_rgba(0,0,0,0.22)] sm:h-auto sm:w-auto sm:rounded-[16px] sm:px-3 sm:py-2.5 sm:text-[13px] touch-manipulation';

  const rightActionActiveClass =
    '!border-sky-300/65 !bg-[image:linear-gradient(150deg,rgba(56,189,248,0.32)_0%,rgba(56,189,248,0.12)_100%)] !text-sky-100 !shadow-[0_4px_14px_rgba(14,165,233,0.28),inset_0_1px_0_rgba(125,211,252,0.28)] !-translate-y-0';

  // Was a 2-stop gradient with a hard-ish jump between deep crimson and
  // bright rose. A wider 4-stop spread across a gentler diagonal reads as
  // one smooth blend instead of two colors stitched together.
  //
  // Needs `!` on background/border/shadow: rightActionBaseClass also sets
  // background-image now (the glass gradient added for button crispness),
  // so without `!important` the two bg-[image:...] utilities collide and
  // whichever one Tailwind happened to generate later in the stylesheet
  // wins — not necessarily this one, regardless of prop order in the
  // className string. contactActionActiveClass already did this correctly;
  // this base class just hadn't needed it before that glass-gradient change.
  const contactActionClass =
    '!border-rose-200/45 !bg-[image:linear-gradient(140deg,rgba(159,18,57,0.90)_0%,rgba(190,24,70,0.90)_32%,rgba(225,29,72,0.88)_64%,rgba(251,113,133,0.82)_100%)] !text-white !shadow-[0_4px_16px_rgba(190,18,60,0.24),0_2px_6px_rgba(0,0,0,0.16),inset_0_1px_0_rgba(255,255,255,0.24)] hover:!border-rose-100/60 hover:!shadow-[0_6px_20px_rgba(225,29,72,0.28),0_2px_7px_rgba(0,0,0,0.16),inset_0_1px_0_rgba(255,255,255,0.28)]';

  const contactActionActiveClass =
    '!border-rose-100/75 !bg-[image:linear-gradient(140deg,rgba(190,24,70,0.96)_0%,rgba(225,29,72,0.95)_45%,rgba(251,113,133,0.90)_100%)] !text-white !shadow-[0_10px_26px_rgba(225,29,72,0.28),inset_0_1px_0_rgba(255,255,255,0.30)] !translate-y-0';

  // Same structure/treatment as contactActionClass (same rightActionBaseClass
  // + a colored `!` override, same active-state pairing) — the search
  // button used to be a one-off icon-only button with its own hardcoded
  // size overrides and no text label, standing apart from every other
  // header button visually. Kept the hue sky/blue (search's own identity)
  // instead of copying Контакти's red so the two don't read as the same
  // action.
  const searchActionClass =
    '!border-sky-300/45 !bg-[image:linear-gradient(140deg,rgba(3,105,161,0.85)_0%,rgba(2,132,199,0.85)_32%,rgba(14,165,233,0.82)_64%,rgba(56,189,248,0.75)_100%)] !text-white !shadow-[0_4px_16px_rgba(14,165,233,0.24),0_2px_6px_rgba(0,0,0,0.16),inset_0_1px_0_rgba(255,255,255,0.24)] hover:!border-sky-100/60 hover:!shadow-[0_6px_20px_rgba(56,189,248,0.28),0_2px_7px_rgba(0,0,0,0.16),inset_0_1px_0_rgba(255,255,255,0.28)]';

  const searchActionActiveClass =
    '!border-sky-100/75 !bg-[image:linear-gradient(140deg,rgba(2,132,199,0.96)_0%,rgba(14,165,233,0.95)_45%,rgba(56,189,248,0.90)_100%)] !text-white !shadow-[0_10px_26px_rgba(56,189,248,0.28),inset_0_1px_0_rgba(255,255,255,0.30)] !translate-y-0';

  const dropdownBaseClass =
    'app-header-dropdown font-ui fixed inset-x-3 top-[calc(var(--header-height,4rem)+0.55rem)] z-[90] max-h-[calc(100svh-var(--header-height,4rem)-1rem)] origin-top overflow-y-auto rounded-[20px] border border-sky-100/16 p-2 text-white shadow-[0_18px_42px_rgba(2,6,23,0.34),0_12px_28px_rgba(2,6,23,0.16),inset_0_1px_0_rgba(255,255,255,0.08)] ring-1 ring-sky-100/10 backdrop-blur-xl select-none transition-all duration-150 ease-out sm:absolute sm:inset-x-auto sm:left-1/2 sm:top-auto sm:mt-5 sm:-translate-x-1/2 sm:rounded-[18px] sm:p-1.5';

  const menuDropdownClass = `${dropdownBaseClass} sm:w-64`;

  const infoDropdownClass = `${dropdownBaseClass} grid grid-cols-2 gap-1 sm:w-[30rem] sm:gap-1.5 md:w-[32rem]`;

  const dropdownItemClass =
    'group flex min-h-10 w-full items-center gap-2.5 rounded-[13px] px-3 py-2.5 text-left text-[13px] font-semibold tracking-[-0.01em] text-slate-100 transition-all duration-150 hover:-translate-y-px hover:bg-sky-500/[0.14] hover:text-white hover:shadow-[0_4px_12px_rgba(14,165,233,0.12)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 active:scale-[0.98] active:translate-y-0 select-none sm:rounded-xl sm:px-3.5 sm:text-[13.5px]';

  const infoDropdownItemClass =
    `${dropdownItemClass} min-h-[2.85rem] gap-2 px-2.5 py-2 text-[12.5px] leading-tight sm:min-h-10 sm:px-3 sm:text-[13px]`;

  const dropdownIconClass =
    'flex h-7 w-7 shrink-0 items-center justify-center rounded-[11px] border border-white/12 bg-white/[0.10] text-sky-200 transition-all duration-150 group-hover:border-sky-300/50 group-hover:bg-sky-400/[0.20] group-hover:text-white group-hover:shadow-[0_2px_8px_rgba(14,165,233,0.18)] sm:h-8 sm:w-8 sm:rounded-xl';

  const overlayBackdropClass = activeMenu
    ? 'fixed inset-x-0 bottom-0 top-[var(--header-height,4rem)] z-[40] bg-slate-950/15'
    : 'fixed inset-x-0 bottom-0 top-[var(--header-height,4rem)] z-[80] bg-slate-950/12';

  const closeAllOverlays = () => {
    setActiveMenu('');
    setShowSearchModal(false);
    setModals({ contact: false, order: false, auth: false, vin: false });
    setAuthInitialTab(null);
  };

  // None of the menu dropdowns or modal portals had an Escape-to-close
  // handler — keyboard users had no way out except Tab-ing to a close
  // button or clicking the backdrop. One shared listener covers all of
  // them since closeAllOverlays already resets every piece of overlay
  // state at once.
  useEffect(() => {
    if (!hasOverlayPortalOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeAllOverlays();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasOverlayPortalOpen]);

  return (
    <header
      suppressHydrationWarning
      className="site-header-shell font-ui relative z-50 flex w-full items-center justify-center text-white"
    >
      {/* The homepage and catalog directories reveal their hero photograph
          through the header at the top. PageHeader's sentinel observer
          fades this background in once the visitor scrolls down. */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 transition-opacity duration-300 ease-out ${
          transparentAtTop ? "opacity-0" : "opacity-100"
        }`}
        style={{
          backgroundColor: "#1e293b",
          backgroundImage: HEADER_BACKGROUND_LAYERS,
          backgroundRepeat: "no-repeat",
          backgroundSize: "100% 100%",
          boxShadow:
            "inset 0 1px 0 rgba(255,255,255,0.08), inset 0 -1px 0 rgba(56,189,248,0.22), 0 8px 22px rgba(15,23,42,0.18), 0 1px 0 rgba(56,189,248,0.14)",
        }}
      />

      <div className="page-shell-inline site-header-row flex items-center justify-between gap-2 sm:gap-4">

        {/* LEFT SECTION */}
        <div className="flex flex-shrink-0 items-center gap-2 sm:gap-4">

          {/* LOGO */}
          <SmartLink
            href="/"
            aria-label="Головна сторінка"
            className="group relative flex select-none items-center"
            onClick={handleBrandClick}
            onContextMenu={preventLogoAssetInteraction}
            onDragStart={preventLogoAssetInteraction}
            onCopy={preventLogoAssetInteraction}
            onCut={preventLogoAssetInteraction}
            draggable={false}
          >
            <Image
              src="/partson-logo-v3.webp"
              alt="Логотип інтернет-магазину автозапчастин PartsON"
              width={184}
              height={100}
              quality={90}
              priority
              fetchPriority="high"
              sizes="(max-width: 639px) 65px, (max-width: 767px) 82px, 92px"
              className="pointer-events-none h-auto w-[65px] select-none object-contain drop-shadow-[0_3px_10px_rgba(2,132,199,0.28)] sm:w-[82px] md:w-[92px]"
              onError={handleLogoLoadError}
              onContextMenu={preventLogoAssetInteraction}
              draggable={false}
            />
          </SmartLink>

          {/* NAVIGATION */}
          <nav ref={navRef} className="relative select-none">
            <ul className="flex items-center gap-1 sm:gap-3">

              {/* MENU BUTTON */}
              <li className="relative select-none">
                <button
                  data-overlay-toggle="menu"
                  aria-expanded={activeMenu === "menu"}
                  aria-label="Меню"
                  onClick={() => toggleMenu("menu")}
                  className={`${buttonBaseClass} ${
                    activeMenu === "menu" ? rightActionActiveClass : ''
                  }`}
                >
                  <Menu size={16} strokeWidth={2.4} className="sm:size-4" aria-hidden="true" />
                  <span className="hidden md:inline cursor-pointer select-none">Меню</span>
                </button>

                <ul inert={activeMenu !== "menu"} className={`${menuDropdownClass} ${
                    activeMenu === "menu"
                      ? "opacity-100 scale-100 translate-y-0 pointer-events-auto"
                      : "opacity-0 scale-95 -translate-y-1 pointer-events-none"
                  }`}>
                  <li>
                    <SmartLink
                      href="/katalog"
                      onClick={() => setActiveMenu('')}
                      className={dropdownItemClass}
                    >
                      <span className={dropdownIconClass} aria-hidden="true"><List size={17} aria-hidden="true" /></span>
                      <span>Каталог</span>
                    </SmartLink>
                  </li>
                  <li>
                    <SmartLink
                      href="/groups"
                      onClick={() => setActiveMenu('')}
                      className={dropdownItemClass}
                    >
                      <span className={dropdownIconClass} aria-hidden="true"><Layers3 size={17} aria-hidden="true" /></span>
                      <span>Групи товарів</span>
                    </SmartLink>
                  </li>
                  <li>
                    <SmartLink
                      href="/auto"
                      onClick={() => setActiveMenu('')}
                      className={dropdownItemClass}
                    >
                      <span className={dropdownIconClass} aria-hidden="true"><CarFront size={17} aria-hidden="true" /></span>
                      <span>Авто</span>
                    </SmartLink>
                  </li>
                  <li>
                    <SmartLink
                      href="/manufacturers"
                      onClick={() => setActiveMenu('')}
                      className={dropdownItemClass}
                    >
                      <span className={dropdownIconClass} aria-hidden="true"><Factory size={17} aria-hidden="true" /></span>
                      <span>Виробники</span>
                    </SmartLink>
                  </li>
                </ul>
              </li>

              {/* INFO BUTTON */}
              <li className="relative select-none">
                <button
                  data-overlay-toggle="info"
                  aria-expanded={activeMenu === "info"}
                  aria-label="Інформація"
                  onClick={() => toggleMenu("info")}
                  className={`${buttonBaseClass} ${
                    activeMenu === "info" ? rightActionActiveClass : ''
                  }`}
                >
                  <Info size={16} strokeWidth={2.4} className="sm:size-4 " aria-hidden="true" />
                  <span className="hidden md:inline cursor-pointer select-none">Інформація</span>
                </button>

                <ul inert={activeMenu !== "info"} className={`${infoDropdownClass} ${
                    activeMenu === "info"
                      ? "opacity-100 scale-100 translate-y-0 pointer-events-auto"
                      : "opacity-0 scale-95 -translate-y-1 pointer-events-none"
                  }`}>
                    <li><SmartLink href="/inform/delivery" onClick={() => setActiveMenu('')} className={infoDropdownItemClass}><span className={dropdownIconClass} aria-hidden="true"><Truck size={17} aria-hidden="true" /></span><span className="min-w-0">Доставка</span></SmartLink></li>
                    <li><SmartLink href="/inform/payment" onClick={() => setActiveMenu('')} className={infoDropdownItemClass}><span className={dropdownIconClass} aria-hidden="true"><CreditCard size={17} aria-hidden="true" /></span><span className="min-w-0">Оплата</span></SmartLink></li>
                    <li><SmartLink href="/inform/about" onClick={() => setActiveMenu('')} className={infoDropdownItemClass}><span className={dropdownIconClass} aria-hidden="true"><Users size={17} aria-hidden="true" /></span><span className="min-w-0">Про нас</span></SmartLink></li>
                    <li><SmartLink href="/inform/location" onClick={() => setActiveMenu('')} className={infoDropdownItemClass}><span className={dropdownIconClass} aria-hidden="true"><MapPin size={17} aria-hidden="true" /></span><span className="min-w-0">Локація</span></SmartLink></li>
                    <li><SmartLink href="/inform/warranty" onClick={() => setActiveMenu('')} className={infoDropdownItemClass}><span className={dropdownIconClass} aria-hidden="true"><ShieldCheck size={17} aria-hidden="true" /></span><span className="min-w-0">Гарантія</span></SmartLink></li>
                    <li><SmartLink href="/inform/returns" onClick={() => setActiveMenu('')} className={infoDropdownItemClass}><span className={dropdownIconClass} aria-hidden="true"><RotateCcw size={17} aria-hidden="true" /></span><span className="min-w-0">Повернення</span></SmartLink></li>
                    <li><SmartLink href="/inform/diagnostics" onClick={() => setActiveMenu('')} className={infoDropdownItemClass}><span className={dropdownIconClass} aria-hidden="true"><Wrench size={17} aria-hidden="true" /></span><span className="min-w-0">Діагностика</span></SmartLink></li>
                    <li><SmartLink href="/blog" onClick={() => setActiveMenu('')} className={infoDropdownItemClass}><span className={dropdownIconClass} aria-hidden="true"><BookOpen size={17} aria-hidden="true" /></span><span className="min-w-0">Блог</span></SmartLink></li>
                    <li><SmartLink href="/inform/privacy" onClick={() => setActiveMenu('')} className={infoDropdownItemClass}><span className={dropdownIconClass} aria-hidden="true"><ShieldCheck size={17} aria-hidden="true" /></span><span className="min-w-0">Конфіденційність</span></SmartLink></li>
                  </ul>
              </li>

            </ul>
          </nav>

        </div>

        {/* SEARCH CENTER */}
        <div className="site-header-search flex min-w-0 flex-1 justify-center px-1 sm:px-3">
          <div className="site-header-search-field hidden lg:block w-full max-w-[480px]">
            {hasDesktopSearch ? renderSearchBar(() => {}) : <SearchBarShell />}
          </div>

          <button
            aria-label="Пошук"
            aria-expanded={showSearchModal}
            className={`group lg:hidden ${rightActionBaseClass} ${searchActionClass} ${
              showSearchModal ? searchActionActiveClass : ''
            }`}
            onClick={toggleSearchModal}
            ref={searchButtonRef}
          >
            <Search
              size={17}
              strokeWidth={2.4}
              className="sm:size-4 transition-transform duration-200 ease-out group-hover:scale-[1.12] group-active:scale-90"
            />
            <span className="hidden sm:inline cursor-pointer select-none">Пошук</span>
          </button>
        </div>

        {/* RIGHT BUTTONS */}
        <div className="flex flex-shrink-0 items-center gap-1 sm:gap-2">

          {/* ACCOUNT */}
          <button
            data-overlay-toggle="auth"
            aria-expanded={modals.auth}
            aria-label="Профіль"
            onPointerEnter={() => { preloadAuthModal(); if (user) void fetchPartnerStatus(user).catch(() => undefined); }}
            onFocus={() => { preloadAuthModal(); if (user) void fetchPartnerStatus(user).catch(() => undefined); }}
            onTouchStart={() => { preloadAuthModal(); if (user) void fetchPartnerStatus(user).catch(() => undefined); }}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              toggleModal('auth');
            }}
            className={`${rightActionBaseClass} ${
              modals.auth
                ? rightActionActiveClass
                : ''
            }`}
          >
            <User size={17} strokeWidth={2.4} className="sm:size-4" />
            <span className="hidden sm:inline cursor-pointer select-none">Профіль</span>
          </button>

          {/* CART */}
          <button
            data-overlay-toggle="order"
            aria-expanded={modals.order}
            // Start loading the window's code (and the partner status it shows)
            // on intent, so the first click doesn't wait for ~230 KB of chunks.
            onPointerEnter={prepareOrderWindow}
            onFocus={prepareOrderWindow}
            onTouchStart={prepareOrderWindow}
            // The badge count is visual only; put it in the accessible name.
            aria-label={
              hasMounted && cartItems.length > 0
                ? `Замовлення, у кошику: ${cartItems.length}`
                : "Замовлення"
            }
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              toggleModal('order');
            }}
            className={`${rightActionBaseClass} ${
              modals.order ? rightActionActiveClass : ''
            }`}
          >
            <ShoppingCart size={17} strokeWidth={2.4} className="sm:size-4" />
            <span className="hidden sm:inline cursor-pointer select-none">Замовлення</span>

            {hasMounted && cartItems.length > 0 && (
              <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full border-[1.5px] border-slate-800 bg-orange-500 px-1 text-[10px] font-black leading-none text-white shadow-[0_4px_10px_rgba(249,115,22,0.45)]">
                {cartItems.length}
              </span>
            )}
          </button>

          {/* PHONE */}
          <button
            data-overlay-toggle="contact"
            aria-expanded={modals.contact}
            aria-label="Контакти"
            onPointerEnter={() => { void loadDeferredUi(() => import('./Contact')).catch(() => undefined); }}
            onFocus={() => { void loadDeferredUi(() => import('./Contact')).catch(() => undefined); }}
            onTouchStart={() => { void loadDeferredUi(() => import('./Contact')).catch(() => undefined); }}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              toggleModal('contact');
            }}
            className={`${rightActionBaseClass} ${contactActionClass} ${
              modals.contact
                ? contactActionActiveClass
                : ''
            }`}
          >
            <Phone size={17} strokeWidth={2.4} className="sm:size-4" />
            <span className="hidden sm:inline cursor-pointer select-none">Контакти</span>
          </button>
        </div>
      </div>

      {hasOverlayPortalOpen &&
        renderPortal(
          <div
            className={overlayBackdropClass}
            onClick={closeAllOverlays}
            aria-hidden="true"
          />
        )}

      {/* SEARCH MODAL */}
      {showSearchModal &&
        renderPortal(
          <div
            ref={searchModalRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="header-search-modal-title"
            className="fixed left-2 right-2 top-[calc(var(--header-height,4rem)+0.55rem)] z-[95] w-auto max-w-[460px] rounded-[22px] border border-white/[0.11] bg-[image:radial-gradient(ellipse_120%_80%_at_10%_0%,rgba(56,189,248,0.16),transparent_52%),radial-gradient(ellipse_80%_60%_at_90%_100%,rgba(37,99,235,0.12),transparent_55%),linear-gradient(155deg,rgba(10,16,36,0.98),rgba(8,20,50,0.97)_54%,rgba(6,16,42,0.98))] p-3.5 shadow-[0_28px_72px_rgba(2,6,23,0.62),0_12px_32px_rgba(2,6,23,0.38),inset_0_1px_0_rgba(255,255,255,0.07)] backdrop-blur-2xl animate-fadeIn sm:left-auto sm:right-4 sm:w-[86%] sm:rounded-[24px] sm:p-4"
          >
            {/* modal header */}
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-[10px] border border-sky-400/25 bg-sky-500/15 text-sky-300">
                  <Search className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <h2 id="header-search-modal-title" className="text-[15px] font-bold tracking-[-0.02em] text-slate-100">
                  Пошук запчастин
                </h2>
              </div>
              <button
                onClick={() => setShowSearchModal(false)}
                aria-label="Закрити пошук"
                className="inline-flex h-10 w-10 items-center justify-center rounded-[12px] border border-white/[0.16] sm:h-8 sm:w-8 sm:rounded-[11px] bg-white/[0.09] text-slate-300 transition-all duration-150 hover:-translate-y-px hover:border-rose-300/40 hover:bg-rose-500/[0.14] hover:text-rose-200 active:translate-y-0 active:scale-95"
              >
                <X className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>

            {/* search bar */}
            {renderSearchBar(() => setShowSearchModal(false))}

            {/* hint chips */}
            <div className="mt-3 flex flex-wrap gap-2 sm:gap-1.5">
              {["Фільтр масляний", "Гальмівні колодки", "Амортизатор"].map(hint => (
                <button
                  key={hint}
                  type="button"
                  className="font-ui rounded-full border border-sky-400/[0.22] bg-sky-500/[0.08] min-h-9 px-3 py-1.5 text-[13px] font-semibold text-sky-300 sm:min-h-0 sm:px-2.5 sm:py-1 sm:text-[11px] transition-all duration-150 hover:border-sky-300/40 hover:bg-sky-400/[0.16] hover:text-sky-100 hover:-translate-y-px active:translate-y-0 active:scale-95"
                  onClick={() => {
                    const input = searchModalRef.current?.querySelector<HTMLInputElement>('[data-search="true"]');
                    if (input) {
                      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                      nativeInputValueSetter?.call(input, hint);
                      input.dispatchEvent(new Event('input', { bubbles: true }));
                      input.focus();
                    }
                  }}
                >
                  {hint}
                </button>
              ))}
            </div>
          </div>
        )}

      {/* MODALS */}
      {windowLoadFailed && Object.values(modals).some(Boolean) && renderPortal(
        <div role="alert" className="fixed inset-x-4 bottom-4 z-[100000] mx-auto max-w-md rounded-2xl border border-white/15 bg-slate-950 p-4 text-sm text-slate-100 shadow-xl">
          <p>Не вдалося відкрити вікно. Перевірте з’єднання й спробуйте ще.</p>
          <div className="mt-3 flex gap-3">
            <button type="button" className="min-h-11 rounded-xl bg-sky-600 px-4 font-semibold hover:bg-sky-500" onClick={() => { setWindowLoadFailed(false); setWindowLoadAttempt(value => value + 1); }}>Спробувати ще</button>
            <button type="button" className="min-h-11 rounded-xl px-4 text-slate-300 hover:text-white" onClick={() => { setWindowLoadFailed(false); setModals({ contact: false, order: false, auth: false, vin: false }); }}>Закрити</button>
          </div>
        </div>
      )}
      {modals.vin && VinRequestComponent &&
        renderPortal(<VinRequestComponent mode="vin" onClose={() => closeModal('vin')} />)}
      {modals.contact &&
        ContactComponent &&
        renderPortal(<ContactComponent onClose={() => closeModal('contact')} />)}
      {modals.order &&
        OrderComponent &&
        renderPortal(<OrderComponent onClose={() => closeModal('order')} />)}
      {modals.auth &&
        AuthModalComponent &&
        renderPortal(
          <AuthModalComponent
            isOpen={modals.auth}
            user={user}
            initialMode={authInitialMode}
            initialAccountTab={authInitialTab}
            onClose={() => closeModal('auth')}
          />
        )}

    </header>
  );
};

// Scroll affordances in LayoutHost must not re-render the navigation tree.
export default React.memo(Header);
