"use client";

import { useEffect, useRef, type ReactNode, type MouseEvent } from "react";
import { usePathname } from "next/navigation";

const revealTargets = ".info-section-heading,.info-content-card,.info-callout,.info-step-card,.info-faq,.info-cta";

export default function InformationMotion({ children, className }: { children: ReactNode; className: string }) {
  const root = useRef<HTMLDivElement>(null);
  const pathname = usePathname();

  useEffect(() => {
    const node = root.current;
    if (!node || !("IntersectionObserver" in window)) return;
    let attachedPage: HTMLElement | null = null;
    let attachedArticle: HTMLElement | null = null;
    let cleanup = () => {};
    const attach = () => {
      const page = node.querySelector<HTMLElement>(".info-page");
      const article = page?.querySelector<HTMLElement>(".info-article") ?? null;
      if (page === attachedPage && article === attachedArticle) return;
      cleanup();
      attachedPage = page;
      attachedArticle = article;
      if (!page || !article) return;
      const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

      const items = Array.from(page.querySelectorAll<HTMLElement>(revealTargets));
      const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const item = entry.target as HTMLElement;
          item.classList.remove("info-motion-pending");
          if (!motion.matches) item.classList.add("info-motion-enter");
          observer.unobserve(item);
        });
      }, { rootMargin: "100px 0px", threshold: 0 });
      items.forEach((item) => {
        if (!motion.matches && item.getBoundingClientRect().top >= innerHeight) item.classList.add("info-motion-pending");
        observer.observe(item);
      });
      const showAll = () => {
        if (motion.matches) items.forEach((item) => item.classList.remove("info-motion-pending", "info-motion-enter"));
      };
      const focus = (event: FocusEvent) => {
        if (!(event.target instanceof HTMLElement)) return;
        const item = event.target.closest<HTMLElement>(".info-motion-pending");
        if (item) {
          item.classList.remove("info-motion-pending");
          observer.unobserve(item);
        }
      };
      // Both contents menus track the same anchored sections.
      const rail = page.querySelector<HTMLElement>(".info-toc-rail");
      const links = page.querySelectorAll<HTMLAnchorElement>(".info-toc-desktop a, .info-toc-rail a");
      const markCurrent = (id: string) => {
        links.forEach((link) => {
          if (link.hash.slice(1) !== id) {
            link.removeAttribute("aria-current");
            return;
          }
          link.setAttribute("aria-current", "location");
          if (rail?.contains(link) && rail.clientWidth) {
            rail.scrollTo({ left: link.offsetLeft - 16, behavior: motion.matches ? "auto" : "smooth" });
          }
        });
      };
      const ids = new Set(Array.from(links, link => link.hash.slice(1)));
      const sections = Array.from(article.querySelectorAll<HTMLElement>("section[id]")).filter(section => ids.has(section.id));
      // Use a narrow band in pixels. Percentage root margins can vary with
      // viewport width, moving the active marker off screen on wide monitors.
      let spy: IntersectionObserver | undefined;
      const watchSections = () => {
        spy?.disconnect();
        const line = Math.round(Math.max(144, window.innerHeight * 0.28));
        spy = new IntersectionObserver(() => {
          const active = sections.filter(section => section.getBoundingClientRect().top <= line + 2).at(-1);
          markCurrent(active?.id ?? sections[0]?.id ?? "");
        }, { rootMargin: `-${line}px 0px ${line + 2 - window.innerHeight}px 0px` });
        sections.forEach(section => spy?.observe(section));
      };
      watchSections();
      window.addEventListener("resize", watchSections);
      motion.addEventListener("change", showAll);
      node.addEventListener("focusin", focus);
      cleanup = () => {
        observer.disconnect();
        spy?.disconnect();
        window.removeEventListener("resize", watchSections);
        motion.removeEventListener("change", showAll);
        node.removeEventListener("focusin", focus);
        items.forEach((item) => item.classList.remove("info-motion-pending", "info-motion-enter"));
      };
    };
    // Layout can hydrate before its streamed page, and transitions replace the article.
    const observer = new MutationObserver(attach);
    observer.observe(node, { childList: true, subtree: true });
    attach();
    return () => {
      observer.disconnect();
      cleanup();
    };
  }, [pathname]);

  const followAnchor = (event: MouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link) return;
    const target = document.getElementById(link.hash.slice(1));
    if (!target || !root.current?.contains(target)) return;
    event.preventDefault();
    const offset = parseFloat(getComputedStyle(target).scrollMarginTop) || 112;
    window.history.replaceState(window.history.state, "", link.hash);
    window.scrollTo({ top: target.getBoundingClientRect().top + scrollY - offset, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  return <div ref={root} className={className} onClick={followAnchor}>{children}</div>;
}
