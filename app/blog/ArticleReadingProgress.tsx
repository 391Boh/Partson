"use client";

import { useEffect, useRef } from "react";

export default function ArticleReadingProgress() {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const article = document.getElementById("blog-reading-content");
    if (!article) return;
    let frame = 0;
    let geometryFrame = 0;
    let top = 0;
    let height = 1;
    let previous = -1;
    // Contents entries for the section being read: heading offsets are
    // cached with the article geometry, so scrolling reads no layout.
    const links = new Map<string, HTMLAnchorElement[]>();
    document.querySelectorAll<HTMLAnchorElement>('.blog-toc a[href^="#section-"]').forEach((link) => {
      const id = link.getAttribute("href")!.slice(1);
      links.set(id, [...(links.get(id) ?? []), link]);
    });
    const headings = [...links.keys()]
      .map((id) => document.getElementById(id))
      .filter((node): node is HTMLElement => Boolean(node));
    let offsets: number[] = [];
    let current = "";
    const mark = (id: string) => {
      if (id === current) return;
      links.get(current)?.forEach((link) => link.removeAttribute("aria-current"));
      current = id;
      links.get(id)?.forEach((link) => link.setAttribute("aria-current", "location"));
    };
    const update = () => {
      frame = 0;
      if (headings.length) {
        const line = window.scrollY + window.innerHeight * 0.3;
        let index = -1;
        for (let i = 0; i < offsets.length && offsets[i] <= line; i++) index = i;
        mark(index >= 0 ? headings[index].id : "");
      }
      const distance = Math.max(1, height - window.innerHeight * 0.5);
      const progress = Math.max(0, Math.min(1, (window.scrollY - top) / distance));
      if (progress === previous) return;
      previous = progress;
      if (bar.current) bar.current.style.transform = `scaleX(${progress})`;
    };
    const measure = () => {
      geometryFrame = 0;
      const bounds = article.getBoundingClientRect();
      top = bounds.top + window.scrollY;
      height = bounds.height;
      offsets = headings.map((heading) => heading.getBoundingClientRect().top + window.scrollY);
      update();
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const scheduleMeasure = () => {
      if (!geometryFrame) geometryFrame = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(scheduleMeasure);
    observer.observe(article);
    const container = article.closest('article');
    if (container && container !== article) observer.observe(container);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", scheduleMeasure, { passive: true });
    measure();

    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(geometryFrame);
      observer.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", scheduleMeasure);
    };
  }, []);
  return (
    <div className="blog-reading-progress" aria-hidden="true">
      <div ref={bar} />
    </div>
  );
}
