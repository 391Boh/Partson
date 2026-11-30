"use client";

import { useCallback, useEffect, useRef, type FocusEvent, type MouseEvent, type TouchEvent } from "react";

import SmartLink from "app/components/SmartLink";
import { prefetchCatalogListing } from "app/lib/catalog-page-prefetch";

type CatalogPrefetchLinkProps = React.ComponentProps<typeof SmartLink> & {
  href: string;
  prefetchCatalogOnTouch?: boolean;
};

export default function CatalogPrefetchLink({
  href,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onTouchStart,
  prefetchCatalogOnTouch = false,
  prefetchOnIntent = true,
  prefetchOnViewport = false,
  ...props
}: CatalogPrefetchLinkProps) {
  const anchorRef = useRef<HTMLAnchorElement | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelHoverWarm = useCallback(() => {
    if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
  }, []);

  useEffect(() => cancelHoverWarm, [href, cancelHoverWarm]);

  const warmCatalog = useCallback(() => {
    void prefetchCatalogListing(href);
  }, [href]);

  const handleMouseEnter = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      cancelHoverWarm();
      // Catalog prefetch performs more work than route prefetch. A link
      // passing under the pointer during scrolling is not an intent to open it.
      const anchor = event.currentTarget;
      if (!document.documentElement.classList.contains("is-scrolling")) {
        hoverTimerRef.current = setTimeout(() => {
          hoverTimerRef.current = null;
          if (anchor.isConnected && anchor.matches(":hover") &&
              !document.documentElement.classList.contains("is-scrolling")) warmCatalog();
        }, 160);
      }
      onMouseEnter?.(event);
    },
    [onMouseEnter, warmCatalog, cancelHoverWarm]
  );

  const handleMouseLeave = useCallback((event: MouseEvent<HTMLAnchorElement>) => {
    cancelHoverWarm();
    onMouseLeave?.(event);
  }, [cancelHoverWarm, onMouseLeave]);

  const handleFocus = useCallback(
    (event: FocusEvent<HTMLAnchorElement>) => {
      warmCatalog();
      onFocus?.(event);
    },
    [onFocus, warmCatalog]
  );

  const handleTouchStart = useCallback(
    (event: TouchEvent<HTMLAnchorElement>) => {
      if (prefetchCatalogOnTouch) warmCatalog();
      onTouchStart?.(event);
    },
    [onTouchStart, prefetchCatalogOnTouch, warmCatalog]
  );

  return (
    <SmartLink
      ref={anchorRef}
      href={href}
      prefetchOnIntent={prefetchOnIntent}
      prefetchOnViewport={prefetchOnViewport}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={handleFocus}
      onTouchStart={handleTouchStart}
      {...props}
    />
  );
}
