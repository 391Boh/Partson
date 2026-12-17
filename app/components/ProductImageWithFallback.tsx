"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { ImageOff, Maximize2 } from "lucide-react";

import dynamic from "next/dynamic";
import { useProductImageUpdate } from "app/lib/product-image-updates";

const ImageModal = dynamic(() => import("app/components/ImageModal"), { ssr: false });
import { buildProductImagePath } from "app/lib/product-image-path";
import {
  clearProductImageMissing,
  clearProductImageSuccess,
  readProductImageMissing,
  readProductImageSuccess,
  writeProductImageMissing,
  writeProductImageSuccess,
} from "app/lib/product-image-client";
import {
  PRODUCT_GALLERY_SELECTION_EVENT,
  readProductGalleryPhotos,
  type ProductGallerySelectionDetail,
} from "app/lib/product-gallery-events";

interface ProductImageWithFallbackProps {
  alt: string;
  width: number;
  height: number;
  className?: string;
  loading?: "eager" | "lazy";
  decoding?: "sync" | "async" | "auto";
  fetchPriority?: "high" | "low" | "auto";
  zoomEnabled?: boolean;
  productCode?: string;
  articleHint?: string;
  hasKnownPhoto?: boolean;
  // The photo's stable, crawlable URL; used until an admin replaces the photo.
  stableSrc?: string;
  fallbackSrc?: string;
  preferCachedPreview?: boolean;
  variant?: "full" | "catalog";
  unoptimized?: boolean;
  syncWithProductGallery?: boolean;
}

const BLUR_DATA_URL =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI4IiBoZWlnaHQ9IjgiPjxyZWN0IHdpZHRoPSI4IiBoZWlnaHQ9IjgiIGZpbGw9IiNmMWY1ZjkiLz48L3N2Zz4=";

const FINAL_RETRY_DELAY_MS = 180;

type ImageStatus = "loading" | "loaded" | "missing";

const isCatalogImageSrc = (src: string) => {
  try {
    const parsed = new URL(src, "http://localhost");
    return parsed.searchParams.get("catalog") === "1";
  } catch {
    return src.includes("catalog=1");
  }
};

export default function ProductImageWithFallback({
  alt,
  width,
  height,
  className,
  loading = "eager",
  decoding = "async",
  fetchPriority = "auto",
  zoomEnabled = true,
  productCode,
  articleHint,
  hasKnownPhoto = true,
  stableSrc = "",
  fallbackSrc = "",
  preferCachedPreview = true,
  variant = "full",
  unoptimized: unoptimizedProp = false,
  syncWithProductGallery = false,
}: ProductImageWithFallbackProps) {
  const openPhotoTitle = "Відкрити зображення";
  const photoLabel = "Фото";

  const normalizedProductCode = (productCode || "").trim();
  const normalizedArticleHint = (articleHint || "").trim();
  const imageUpdate = useProductImageUpdate(normalizedProductCode, normalizedArticleHint);
  const cacheBustToken = imageUpdate.token;

  const primarySrc = useMemo(
    () =>
      stableSrc && !cacheBustToken
        ? stableSrc
        : (hasKnownPhoto || cacheBustToken) && normalizedProductCode
        ? buildProductImagePath(normalizedProductCode, normalizedArticleHint || undefined, {
            catalog: variant === "catalog",
            noFallback: true,
            cacheBust: cacheBustToken || undefined,
          })
        : fallbackSrc,
    [stableSrc, cacheBustToken, hasKnownPhoto, normalizedProductCode, normalizedArticleHint, variant, fallbackSrc]
  );
  const recoverySrc = useMemo(
    () =>
      (hasKnownPhoto || cacheBustToken) && normalizedProductCode
        ? buildProductImagePath(normalizedProductCode, normalizedArticleHint || undefined, {
            catalog: variant === "catalog",
            retryToken: 1,
            cacheBust: cacheBustToken || undefined,
          })
        : "",
    [cacheBustToken, hasKnownPhoto, normalizedProductCode, normalizedArticleHint, variant]
  );
  const finalRetrySrc = useMemo(
    () =>
      (hasKnownPhoto || cacheBustToken) && normalizedProductCode
        ? buildProductImagePath(normalizedProductCode, normalizedArticleHint || undefined, {
            catalog: variant === "catalog",
            retryToken: 2,
            cacheBust: cacheBustToken || undefined,
          })
        : "",
    [cacheBustToken, hasKnownPhoto, normalizedProductCode, normalizedArticleHint, variant]
  );

  // The page's primary photo: server HTML requests and paints it (and the
  // page preloads it), so nothing may cover or replace it after hydration.
  const preferImmediateDecode = loading === "eager" && fetchPriority === "high";
  const [requestSrc, setRequestSrc] = useState(primarySrc || "");
  const [cachedPreviewSrc, setCachedPreviewSrc] = useState("");
  const [status, setStatus] = useState<ImageStatus>(primarySrc ? "loading" : "missing");
  const [finalRetryQueued, setFinalRetryQueued] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [selectedGallerySrc, setSelectedGallerySrc] = useState("");
  const requestSrcRef = useRef("");
  const statusRef = useRef<ImageStatus>(primarySrc ? "loading" : "missing");

  useEffect(() => {
    requestSrcRef.current = requestSrc;
  }, [requestSrc]);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    if (!syncWithProductGallery || !normalizedProductCode) return;

    const handleGallerySelection = (event: Event) => {
      const detail = (event as CustomEvent<ProductGallerySelectionDetail>).detail;
      if (!detail || detail.code.trim() !== normalizedProductCode) return;

      const nextSrc = (detail.imageUrl || "").trim();
      setLightboxOpen(false);
      setFinalRetryQueued(false);
      setSelectedGallerySrc(nextSrc);

      if (nextSrc) {
        setRequestSrc(nextSrc);
        setStatus("loading");
        return;
      }

      if (primarySrc) {
        setRequestSrc(primarySrc);
        setStatus("loading");
      } else {
        setRequestSrc("");
        setStatus("missing");
      }
    };

    window.addEventListener(PRODUCT_GALLERY_SELECTION_EVENT, handleGallerySelection);
    return () => window.removeEventListener(PRODUCT_GALLERY_SELECTION_EVENT, handleGallerySelection);
  }, [normalizedProductCode, primarySrc, syncWithProductGallery]);

  // Initialize / reset when product identity changes
  useEffect(() => {
    setLightboxOpen(false);
    setFinalRetryQueued(false);
    setSelectedGallerySrc("");
    setCachedPreviewSrc("");

    if (imageUpdate.previewSrc) {
      const alreadyDecoded = requestSrcRef.current === imageUpdate.previewSrc && statusRef.current === "loaded";
      setRequestSrc(imageUpdate.previewSrc);
      setStatus(alreadyDecoded ? "loaded" : "loading");
      return;
    }
    if (!hasKnownPhoto && fallbackSrc && !cacheBustToken) {
      setRequestSrc(fallbackSrc);
      setStatus("loading");
      return;
    }
    if (!hasKnownPhoto && !cacheBustToken) {
      if (normalizedProductCode) {
        writeProductImageMissing(normalizedProductCode, normalizedArticleHint || undefined);
      }
      setRequestSrc("");
      setStatus("missing");
      return;
    }

    if (preferCachedPreview && normalizedProductCode && !cacheBustToken) {
      const isKnownMissing = readProductImageMissing(
        normalizedProductCode,
        normalizedArticleHint || undefined
      );
      if (isKnownMissing) {
        setRequestSrc("");
        setStatus("missing");
        return;
      }

      const cached = readProductImageSuccess(
        normalizedProductCode,
        normalizedArticleHint || undefined
      );
      if (cached && variant === "full" && isCatalogImageSrc(cached)) {
        // Reuse the already downloaded thumbnail while the full request continues.
        setCachedPreviewSrc(cached);
      }
      // Swapping the primary photo for a cached copy (often a data: URL)
      // remounted it after hydration and made that the page's LCP paint.
      if (cached && !(variant === "full" && isCatalogImageSrc(cached)) && !(preferImmediateDecode && primarySrc)) {
        const isAlreadyShowingSameSrc =
          statusRef.current === "loaded" && requestSrcRef.current === cached;
        setRequestSrc(cached);
        if (!isAlreadyShowingSameSrc) setStatus("loading");
        return;
      }
    }

    if (!primarySrc) {
      setRequestSrc("");
      setStatus("missing");
      return;
    }

    setRequestSrc(primarySrc);
    setStatus("loading");
  }, [
    hasKnownPhoto,
    fallbackSrc,
    imageUpdate.previewSrc,
    cacheBustToken,
    normalizedArticleHint,
    normalizedProductCode,
    preferCachedPreview,
    preferImmediateDecode,
    primarySrc,
    variant,
  ]);

  // Delayed final retry — mirrors ProductCardImage behaviour
  useEffect(() => {
    if (selectedGallerySrc) return;
    if (!hasKnownPhoto) return;
    if (status !== "missing") return;
    if (!finalRetrySrc) return;
    if (finalRetryQueued) return;

    const timeoutId = window.setTimeout(() => {
      setFinalRetryQueued(true);
      setRequestSrc(finalRetrySrc);
      setStatus("loading");
    }, FINAL_RETRY_DELAY_MS);

    return () => window.clearTimeout(timeoutId);
  }, [finalRetryQueued, finalRetrySrc, hasKnownPhoto, selectedGallerySrc, status]);

  const handleLoad = useCallback(() => {
      if (!requestSrc) return;
      if (!selectedGallerySrc || requestSrc !== selectedGallerySrc) {
        writeProductImageSuccess(
          normalizedProductCode,
          normalizedArticleHint || undefined,
          requestSrc
        );
        clearProductImageMissing(normalizedProductCode, normalizedArticleHint || undefined);
      }
      setStatus("loaded");
    },
    [normalizedArticleHint, normalizedProductCode, requestSrc, selectedGallerySrc]
  );

  const handleError = useCallback(() => {
    if (selectedGallerySrc && requestSrc === selectedGallerySrc) {
      setSelectedGallerySrc("");
      if (primarySrc) {
        setRequestSrc(primarySrc);
        setStatus("loading");
      } else {
        setRequestSrc("");
        setStatus("missing");
      }
      if (syncWithProductGallery) {
        window.dispatchEvent(new CustomEvent<ProductGallerySelectionDetail>(PRODUCT_GALLERY_SELECTION_EVENT, {
          detail: { code: normalizedProductCode, imageUrl: null },
        }));
      }
      return;
    }

    clearProductImageSuccess(normalizedProductCode, normalizedArticleHint || undefined);

    if (!hasKnownPhoto) {
      writeProductImageMissing(normalizedProductCode, normalizedArticleHint || undefined);
      setRequestSrc("");
      setStatus("missing");
      return;
    }

    if (finalRetryQueued) {
      setStatus("missing");
      return;
    }

    if (requestSrc && requestSrc !== recoverySrc && recoverySrc) {
      setRequestSrc(recoverySrc);
      setStatus("loading");
      return;
    }

    if (requestSrc && requestSrc !== finalRetrySrc && finalRetrySrc) {
      setFinalRetryQueued(true);
      setRequestSrc(finalRetrySrc);
      setStatus("loading");
      return;
    }

    setStatus("missing");
  }, [
    finalRetryQueued,
    finalRetrySrc,
    hasKnownPhoto,
    normalizedArticleHint,
    normalizedProductCode,
    primarySrc,
    recoverySrc,
    requestSrc,
    selectedGallerySrc,
    syncWithProductGallery,
  ]);

  const handleImageRef = useCallback(
    (node: HTMLImageElement | null) => {
      if (!node || !requestSrc || !node.complete) return;

      // A high-priority preload can finish before React hydrates this client
      // component. In that case the native load event has already fired and
      // `onLoad` will not necessarily run again, which previously left the
      // skeleton over a fully downloaded image. Read the DOM state during the
      // ref commit so cached/preloaded images become visible immediately.
      if (node.naturalWidth > 0) {
        handleLoad();
      } else {
        handleError();
      }
    },
    [handleError, handleLoad, requestSrc]
  );

  const isLoaded = status === "loaded";
  const showPlaceholder = (!primarySrc && !selectedGallerySrc) || status === "missing";
  const showCachedPreview = Boolean(cachedPreviewSrc && !selectedGallerySrc && !showPlaceholder && !isLoaded);
  // The primary photo shows its blur placeholder until it decodes; an opaque
  // skeleton over it hid the server-rendered image until hydration.
  const showSkeleton = !showPlaceholder && !isLoaded && !showCachedPreview && !preferImmediateDecode;
  const canOpen = zoomEnabled && isLoaded;

  // On the product page the viewer pages through the gallery's photos,
  // starting at the one on screen; elsewhere it fetches the extras itself.
  const viewerGallery = useMemo(() => {
    if (!lightboxOpen || !syncWithProductGallery || !normalizedProductCode) return {};
    const photos = readProductGalleryPhotos(normalizedProductCode);
    if (photos.length < 2) return {};
    const shown = selectedGallerySrc ? photos.indexOf(selectedGallerySrc) : 0;
    const list = [...photos];
    if (shown <= 0 && requestSrc) list[0] = requestSrc;
    return { images: list, startIndex: Math.max(0, shown) };
  }, [lightboxOpen, normalizedProductCode, requestSrc, selectedGallerySrc, syncWithProductGallery]);

  const openLightbox = useCallback(() => {
    if (!canOpen) return;
    setLightboxOpen(true);
  }, [canOpen]);

  const renderPlaceholder = () => (
    <div className="relative flex items-center justify-center text-center px-5">
      <div className="absolute inset-x-3 top-1/2 hidden h-px -translate-y-5 bg-gradient-to-r from-transparent via-slate-300/75 to-transparent sm:block" />
      <ImageOff
        size={34}
        strokeWidth={1.7}
        className="relative text-slate-400/90"
        aria-hidden="true"
      />
    </div>
  );

  if (showPlaceholder) {
    return (
      <div
        role="img"
        aria-label={alt}
        className={`${className ?? ""} flex items-center justify-center rounded-xl border border-slate-200 bg-[image:linear-gradient(160deg,#f8fafc,#f1f5f9)]`}
      >
        {renderPlaceholder()}
      </div>
    );
  }

  return (
    <>
      {/* A click anywhere on the photo opens it; keyboard and screen-reader
          users get the real "Фото" button below. Making this wrapper a
          role="button" too nested one control inside another. */}
      <div
        onClick={openLightbox}
        className={`${className ?? ""} group relative overflow-hidden rounded-xl bg-[image:linear-gradient(160deg,#f8fafc,#f1f5f9)] ${
          canOpen ? "cursor-zoom-in" : ""
        }`}
      >
        {showSkeleton ? (
          <div className="absolute inset-0 z-10 pointer-events-none bg-gradient-to-br from-slate-200 via-slate-100 to-slate-200 transition-opacity duration-200" />
        ) : null}

        {showCachedPreview ? (
          <Image
            src={cachedPreviewSrc}
            alt=""
            fill
            unoptimized
            loading="eager"
            decoding="async"
            className="product-cached-preview object-contain"
          />
        ) : null}

        {requestSrc ? (
          <Image
            key={requestSrc}
            ref={handleImageRef}
            src={requestSrc}
            alt={alt}
            priority={preferImmediateDecode}
            loading={loading}
            decoding={preferImmediateDecode ? "sync" : decoding}
            fetchPriority={fetchPriority}
            onLoad={handleLoad}
            onError={handleError}
            width={width}
            height={height}
            sizes={variant === "catalog"
              ? "(max-width: 767px) 100vw, (max-width: 1279px) 46vw, 520px"
              : "(max-width: 639px) 280px, (max-width: 1023px) 460px, 520px"}
            // A background SVG can become a separate LCP candidate even
            // after the preloaded photo paints. Keep blur for lazy photos.
            placeholder={preferImmediateDecode || showCachedPreview ? "empty" : "blur"}
            blurDataURL={BLUR_DATA_URL}
            // /product-image/[code] used to be listed here too, which made
            // this `unoptimized` for essentially every real product photo —
            // that route always serves a fixed up-to-1400x1400 image
            // regardless of viewport (app/product-image/[code]/route.ts's
            // FULL_IMAGE_MAX_WIDTH/HEIGHT), and `unoptimized` skips Next's
            // own resizing entirely, so the `sizes` above had no effect: a
            // phone on a ~350px box downloaded the same ~1400px file as a
            // desktop. /product-image/** is already in next.config.ts's
            // localPatterns, so Next's optimizer can fetch and further
            // resize it per deviceSizes bucket (cached a year via
            // minimumCacheTTL) — a one-time re-encode cost per size, well
            // worth it for this page's single largest, most-requested image.
            unoptimized={unoptimizedProp || requestSrc.startsWith("data:image/")}
            // The page's primary (eager, high-priority) photo is never hidden
            // behind the hydration-driven fade: server HTML shows it as soon
            // as it decodes, so it doesn't
            // depend on JS for users or for crawlers judging what's visible.
            className={`h-full w-full object-contain ${
              preferImmediateDecode
                ? ""
                : `transition-[opacity,transform] duration-180 ${
                    isLoaded ? "opacity-100 scale-100" : "opacity-0 scale-[1.01]"
                  }`
            }`}
          />
        ) : null}

        {canOpen ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              openLightbox();
            }}
            aria-label={`${photoLabel}: ${alt} — відкрити`}
            className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white/95 px-2.5 py-1 text-[11px] font-semibold text-slate-600 shadow-sm transition hover:border-slate-300 hover:bg-white hover:text-slate-900"
            title={openPhotoTitle}
          >
            <Maximize2 size={13} aria-hidden="true" />
            {photoLabel}
          </button>
        ) : null}
      </div>

      {lightboxOpen && canOpen ? (
        <ImageModal
          src={requestSrc}
          {...viewerGallery}
          productCode={viewerGallery.images ? undefined : normalizedProductCode || undefined}
          title={alt}
          onClose={() => setLightboxOpen(false)}
        />
      ) : null}
    </>
  );
}
