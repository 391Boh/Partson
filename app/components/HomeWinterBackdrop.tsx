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
      {/* Night sky → aurora ribbons → frost crystals → snow (far, near,
          soft foreground flakes) → snowdrifts. Only transform/opacity move. */}
      <span className="home-winter-aurora home-winter-aurora-a" />
      <span className="home-winter-aurora home-winter-aurora-b" />
      <svg className="home-winter-crystal home-winter-crystal-left" viewBox="-50 -50 100 100"><use href="#home-winter-flake" /></svg>
      <svg className="home-winter-crystal home-winter-crystal-right" viewBox="-50 -50 100 100"><use href="#home-winter-flake" /></svg>
      <span className="home-winter-snow home-winter-snow-far" />
      <span className="home-winter-snow home-winter-snow-near" />
      <span className="home-winter-snow home-winter-snow-bokeh" />
      <svg className="home-winter-drifts" viewBox="0 0 1440 120" preserveAspectRatio="none">
        <path className="home-winter-drift-back" d="M0 62C140 30 260 34 390 52S640 86 790 60 1060 18 1210 36 1380 70 1440 58V120H0Z" />
        <path className="home-winter-drift-front" d="M0 92C120 74 250 70 380 84S600 108 760 92 1020 62 1180 76 1360 100 1440 90V120H0Z" />
      </svg>
      <svg width="0" height="0" className="absolute">
        <defs>
          <g id="home-winter-flake" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.4">
            {[0, 60, 120].map((angle) => (
              <g key={angle} transform={`rotate(${angle})`}>
                <path d="M0-46V46" />
                <path d="M0-30l-9-9M0-30l9-9M0-14l-7-7M0-14l7-7M0 30l-9 9M0 30l9 9M0 14l-7 7M0 14l7 7" />
              </g>
            ))}
            <circle r="6" />
          </g>
        </defs>
      </svg>
    </div>
  );
}
