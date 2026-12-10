"use client";

import { useEffect, useRef } from "react";

/** CSS owns the light sweep; this only controls whether it can play. */
export default function HomeArrivalsBackdrop() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const backdrop = ref.current;
    const section = backdrop?.closest("section");
    if (!backdrop || !section || typeof IntersectionObserver === "undefined") return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const connection = (navigator as Navigator & {
      connection?: EventTarget & { saveData?: boolean };
    }).connection;
    let visible = false;
    const sync = () => {
      backdrop.dataset.flow = visible && !document.hidden && !reducedMotion.matches && !connection?.saveData
        ? "running" : "paused";
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && entry.intersectionRatio >= .05;
      // Hover contours are requested only once the block is on screen.
      if (entry.isIntersecting) section.dataset.seen = "";
      sync();
    }, { threshold: [0, .05] });

    observer.observe(section);
    reducedMotion.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    connection?.addEventListener?.("change", sync);
    return () => {
      observer.disconnect();
      reducedMotion.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
      connection?.removeEventListener?.("change", sync);
    };
  }, []);

  return <div ref={ref} aria-hidden="true" className="home-arrivals-backdrop">
    <span className="home-arrivals-flow" />
  </div>;
}
