"use client";

import { useCallback, useState, type ReactNode } from "react";

export interface AutoModelImageData {
  src: string;
  /** 800w, for phones at 2–3× density; older photos may not have it. */
  srcMedium?: string;
  srcLarge: string;
  width: number;
  height: number;
}

interface AutoModelImageProps {
  photo: AutoModelImageData | null | undefined;
  /** Shown when there is no photo or it fails to load: the make's logo or the car icon. */
  fallback: ReactNode;
  /** Empty for a card (the link already names the model); a description in the model header. */
  alt?: string;
  sizes: string;
  variant: "card" | "hero";
  priority?: boolean;
  className?: string;
}

// The cut-out car on its shared 16:9 canvas. The frame reserves the space
// before the file arrives, so a slow, missing or broken photo never moves
// the layout: it simply shows the fallback in the same box.
export default function AutoModelImage({ photo, fallback, alt = "", sizes, variant, priority = false, className = "" }: AutoModelImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const usable = photo && failedSrc !== photo.src ? photo : null;
  const src = usable?.src;
  // A server-rendered <img> can fail before React hydrates and attaches
  // onError; such an image is already complete with no pixels.
  const checkLoaded = useCallback((image: HTMLImageElement | null) => {
    if (image && src && image.complete && image.naturalWidth === 0) setFailedSrc(src);
  }, [src]);

  return (
    <span className={`amodel-img amodel-img--${variant}${usable ? "" : " amodel-img--empty"} ${className}`.trim()}>
      {usable ? (
        // eslint-disable-next-line @next/next/no-img-element -- pre-sized WebP variants from the model photo store; next/image would re-encode them
        <img
          key={usable.src}
          ref={checkLoaded}
          src={usable.src}
          srcSet={`${usable.src} 480w, ${usable.srcMedium ? `${usable.srcMedium} 800w, ` : ""}${usable.srcLarge} 1200w`}
          sizes={sizes}
          width={usable.width}
          height={usable.height}
          alt={alt}
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : "auto"}
          decoding="async"
          onError={() => setFailedSrc(usable.src)}
        />
      ) : (
        <span className="amodel-img__fallback">{fallback}</span>
      )}
    </span>
  );
}
