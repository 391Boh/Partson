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
    const update = () => {
      frame = 0;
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
