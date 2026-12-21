"use client";

import Image from "next/image";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, ViewTransition, type KeyboardEvent, type MouseEvent } from "react";
import { CarFront, ChevronLeft, ChevronRight, Factory, LayoutGrid, Layers3 } from "lucide-react";

import { preferredScrollBehavior } from "app/lib/scroll-behavior";
import SmartLink from "app/components/SmartLink";
import type { DirectorySection } from "app/lib/directory-appearance";

export type ControlBarItem = {
  key: string;
  href: string;
  label: string;
  image: string;
  darkImage?: string | null;
  logo?: boolean;
};

const SECTIONS: Array<{ id: DirectorySection; href: string; label: string; icon: typeof CarFront }> = [
  { id: "auto", href: "/auto", label: "Авто", icon: CarFront },
  { id: "groups", href: "/groups", label: "Категорії", icon: Layers3 },
  { id: "manufacturers", href: "/manufacturers", label: "Виробники", icon: Factory },
];

const ALL_LABEL: Record<DirectorySection, string> = {
  auto: "Усі марки",
  groups: "Усі категорії",
  manufacturers: "Усі бренди",
};

// Switching sections keeps the bar in place: the underline slides, the page below
// cross-fades (see ::view-transition rules for "dir-nav").
const NAV_TRANSITION = ["dir-nav"];

const isPlainClick = (event: MouseEvent) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

// Before paint on the client, nothing on the server.
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export default function DirectoryControlBarClient({
  section,
  items,
}: {
  section: DirectorySection;
  items: ControlBarItem[];
}) {
  const pathname = usePathname() || "";
  const hubPath = `/${section}`;
  const onHub = pathname === hubPath;
  // /groups opens a system in place; the directory reports which one.
  const [hubCategory, setHubCategory] = useState<string | null>(null);
  const [light, setLight] = useState(false);
  const barRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });

  useEffect(() => {
    if (section !== "groups") return;
    const read = () => setHubCategory(new URLSearchParams(window.location.search).get("category"));
    const onActive = (event: Event) => setHubCategory((event as CustomEvent<string | null>).detail ?? null);
    read();
    window.addEventListener("popstate", read);
    window.addEventListener("groups:active", onActive);
    return () => {
      window.removeEventListener("popstate", read);
      window.removeEventListener("groups:active", onActive);
    };
  }, [section, pathname]);

  const activeKey = (() => {
    if (onHub) return section === "groups" ? hubCategory : null;
    const match = items.find((item) => pathname === item.href || pathname.startsWith(`${item.href}/`));
    return match?.key ?? null;
  })();

  // Cache layout when it changes. Scrolling only compares the document
  // position with the cached boundary, without a layout read per frame.
  useIsoLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    let frame = 0;
    let geometryFrame = 0;
    let barBottom = 0;
    let heroBottom = Infinity;
    let currentLight: boolean | undefined;
    let observedHero: HTMLElement | null = null;
    const selector = ".directory-intro, .directory-detail-hero";
    const update = () => {
      frame = 0;
      const nextLight = heroBottom - window.scrollY < barBottom + 150;
      if (nextLight === currentLight) return;
      currentLight = nextLight;
      setLight(nextLight);
    };
    const measure = () => {
      geometryFrame = 0;
      barBottom = bar.getBoundingClientRect().bottom;
      const hero = document.querySelector<HTMLElement>(selector);
      heroBottom = hero ? hero.getBoundingClientRect().bottom + window.scrollY : Infinity;
      if (hero !== observedHero) {
        if (observedHero) sizes.unobserve(observedHero);
        if (hero) sizes.observe(hero);
        observedHero = hero;
      }
      update();
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const scheduleMeasure = () => {
      if (!geometryFrame) geometryFrame = requestAnimationFrame(measure);
    };
    const sizes = new ResizeObserver(scheduleMeasure);
    sizes.observe(bar);
    const content = bar.closest("main") ?? document.body;
    const streamed = new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
        node instanceof Element && (node.matches(selector) || node.querySelector(selector))
      ))) scheduleMeasure();
    });
    streamed.observe(content, { childList: true, subtree: true });
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", scheduleMeasure, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(geometryFrame);
      sizes.disconnect();
      streamed.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", scheduleMeasure);
    };
  }, [pathname]);

  // All and the two paging controls stay put. Only the links between
  // them scroll, including when focus arrives from the keyboard.
  useIsoLayoutEffect(() => {
    const rail = railRef.current;
    if (!rail) return;

    const syncEdges = () => {
      const start = rail.scrollLeft <= 1;
      const end = rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 1;
      setEdges(prev => prev.start === start && prev.end === end ? prev : { start, end });
    };
    const center = () => {
      const current = rail.querySelector<HTMLElement>("[aria-current]");
      const left = current ? current.offsetLeft - (rail.clientWidth - current.offsetWidth) / 2 : 0;
      rail.scrollTo({ left, behavior: "instant" });
      syncEdges();
    };
    const resize = new ResizeObserver(center);
    resize.observe(rail);
    rail.addEventListener("scroll", syncEdges, { passive: true });
    center();
    return () => {
      resize.disconnect();
      rail.removeEventListener("scroll", syncEdges);
    };
  }, [activeKey, items]);

  const moveRail = (direction: number) => {
    const rail = railRef.current;
    if (rail) rail.scrollBy({ left: direction * rail.clientWidth * 0.8, behavior: preferredScrollBehavior() });
  };

  const navigateRail = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const rail = event.currentTarget;
    const current = event.target;
    if (!(current instanceof HTMLAnchorElement)) return;
    let next: Element | null;
    switch (event.key) {
      case "ArrowLeft": next = current.previousElementSibling; break;
      case "ArrowRight": next = current.nextElementSibling; break;
      case "Home": next = rail.firstElementChild; break;
      case "End": next = rail.lastElementChild; break;
      default: return;
    }
    event.preventDefault();
    if (!(next instanceof HTMLAnchorElement)) return;
    next.focus({ preventScroll: true });
    // A long category can fill the rail. Pin the ends explicitly so
    // scroll-padding never leaves a few pixels beyond Home or End.
    if (next === rail.firstElementChild) rail.scrollLeft = 0;
    else if (next === rail.lastElementChild) rail.scrollLeft = rail.scrollWidth;
    else if (next.offsetLeft < rail.scrollLeft || next.offsetLeft + next.offsetWidth > rail.scrollLeft + rail.clientWidth) {
      rail.scrollLeft = next.offsetLeft - (rail.clientWidth - next.offsetWidth) / 2;
    }
  };

  const allOn = onHub && !(section === "groups" && hubCategory);
  const closeGroup = (event: MouseEvent) => {
    if (section === "groups" && onHub && hubCategory && isPlainClick(event)) {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent("groups:close"));
    }
  };

  return (
    <ViewTransition name="dir-bar" share="dir-bar" default="none">
      <nav ref={barRef} className="dir-bar" data-tone={light ? "light" : "dark"} aria-label="Навігація каталогом">
        <div className="page-shell-inline dir-bar__inner">
          <div className="dir-bar__sections" role="group" aria-label="Розділи каталогу">
            {SECTIONS.map(({ id, href, label, icon: Icon }) => (
              <SmartLink
                key={id}
                href={href}
                transitionTypes={NAV_TRANSITION}
                className="dir-bar__section"
                aria-current={id === section ? (allOn ? "page" : "true") : undefined}
                onClick={id === section ? closeGroup : undefined}
              >
                {id === section && (
                  <ViewTransition name="dir-nav-pill" share="dir-pill" default="none">
                    <span className="dir-bar__indicator" aria-hidden="true" />
                  </ViewTransition>
                )}
                <Icon size={18} strokeWidth={2} aria-hidden="true" />
                {label}
              </SmartLink>
            ))}
          </div>

          {items.length > 0 && (
            <div className="dir-bar__shortcuts" role="group" aria-label={ALL_LABEL[section]}>
              <SmartLink
                href={hubPath}
                className="dir-bar__all"
                aria-current={allOn ? "page" : undefined}
                aria-label={ALL_LABEL[section]}
                title={ALL_LABEL[section]}
                onClick={closeGroup}
              >
                <LayoutGrid size={17} aria-hidden="true" />
                <span>{ALL_LABEL[section]}</span>
              </SmartLink>
              <button type="button" className="dir-bar__step" aria-label="Прокрутити ліворуч"
                disabled={edges.start} onClick={() => moveRail(-1)}>
                <ChevronLeft size={20} aria-hidden="true" />
              </button>
              <div className="dir-bar__rail" data-section={section} ref={railRef} onKeyDown={navigateRail}
                data-start={edges.start} data-end={edges.end}>
                {items.map(item => {
                  const on = item.key === activeKey;
                  const src = (!light && item.darkImage) || item.image;
                  return (
                    <SmartLink
                      key={item.key}
                      href={item.href}
                      className="dir-bar__item"
                      prefetchOnIntent={!(section === "groups" && onHub)}
                      data-logo={item.logo || undefined}
                      aria-current={on ? (pathname === item.href ? "page" : "true") : undefined}
                      aria-label={item.label}
                      title={item.label}
                      onClick={event => {
                        if (section === "groups" && onHub && isPlainClick(event)) {
                          event.preventDefault();
                          if (!on) window.dispatchEvent(new CustomEvent("groups:open", { detail: item.key }));
                        }
                      }}
                    >
                      <Image src={src} alt="" width={item.logo ? 40 : 30} height={30}
                        unoptimized={src.endsWith(".svg") || src === item.darkImage} />
                      <span>{item.label}</span>
                    </SmartLink>
                  );
                })}
              </div>
              <button type="button" className="dir-bar__step" aria-label="Прокрутити праворуч"
                disabled={edges.end} onClick={() => moveRail(1)}>
                <ChevronRight size={20} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </nav>
    </ViewTransition>
  );
}
