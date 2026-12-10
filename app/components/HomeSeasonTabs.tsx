"use client";

import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Snowflake, Sparkles } from "lucide-react";

type SeasonTab = { id: string; label: string; icon: "snow" | "spark"; panel: ReactNode };

const ICONS = { snow: Snowflake, spark: Sparkles };

/**
 * Two-tab switch for the homepage seasonal block. Both panels are server
 * rendered (every link stays in the HTML); this only toggles which one shows.
 * The card entrance animation is armed after the first switch, so nothing
 * animates offscreen on page load.
 */
export default function HomeSeasonTabs({ tabs }: { tabs: SeasonTab[] }) {
  const [active, setActive] = useState(0);
  const [armed, setArmed] = useState(false);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  const select = (index: number, focus = false) => {
    if (index !== active) setArmed(true);
    setActive(index);
    if (focus) buttons.current[index]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = tabs.length - 1;
    const next = event.key === "ArrowRight" ? (active === last ? 0 : active + 1)
      : event.key === "ArrowLeft" ? (active === 0 ? last : active - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? last : -1;
    if (next < 0) return;
    event.preventDefault();
    select(next, true);
  };

  return (
    <div className="home-season" data-animate={armed ? "" : undefined}>
      <div
        role="tablist"
        aria-label="Сезонний товар"
        className="home-season-tabs"
        style={{ "--season-tab": active, "--season-tabs": tabs.length } as CSSProperties}
        onKeyDown={onKeyDown}
      >
        <span aria-hidden="true" className="home-season-tabs-thumb" />
        {tabs.map((tab, index) => {
          const Icon = ICONS[tab.icon];
          return (
            <button
              key={tab.id}
              ref={(node) => { buttons.current[index] = node; }}
              type="button"
              role="tab"
              id={`home-season-tab-${tab.id}`}
              aria-controls={`home-season-panel-${tab.id}`}
              aria-selected={index === active}
              tabIndex={index === active ? 0 : -1}
              className="home-season-tab"
              onClick={() => select(index)}
            >
              <Icon size={16} aria-hidden="true" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {tabs.map((tab, index) => (
        // Both panels share one grid cell, so the block keeps the height of
        // the taller one and nothing below it moves on a switch; the inactive
        // one is inert and invisible, and its images are already loaded.
        <div
          key={tab.id}
          role="tabpanel"
          id={`home-season-panel-${tab.id}`}
          aria-labelledby={`home-season-tab-${tab.id}`}
          aria-hidden={index !== active}
          inert={index !== active}
          data-active={index === active ? "" : undefined}
          className="home-season-panel"
        >
          {tab.panel}
        </div>
      ))}
    </div>
  );
}
