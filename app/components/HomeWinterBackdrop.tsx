"use client";

import { useEffect, useRef } from "react";

/** CSS owns the snowfall; this only lets it play while the block is visible. */
export default function HomeWinterBackdrop() {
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
      visible = entry.isIntersecting;
      // Hover contours (SVG backgrounds) are requested only once the block
      // is close, so they never compete with the first screen's downloads.
      if (visible) section.dataset.seen = "";
      sync();
    }, { rootMargin: "300px 0px" });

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

  return (
    <div ref={ref} aria-hidden="true" className="home-winter-backdrop">
      <span className="home-winter-snow home-winter-snow-near" />
      <span className="home-winter-snow home-winter-snow-far" />
    </div>
  );
}
