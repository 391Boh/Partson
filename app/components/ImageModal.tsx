"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { ChevronLeft, ChevronRight, Minus, Plus, X } from "lucide-react";
import { createPortal } from "react-dom";

import ProductGalleryThumbnail from "app/components/ProductGalleryThumbnail";

interface ImageModalProps {
  /** The photo that was clicked. */
  src: string;
  /** Every photo of the product, in gallery order. Defaults to [src]. */
  images?: string[];
  /** Index of `src` within `images`. */
  startIndex?: number;
  /** Fetches the product's extra photos when `images` is not given. */
  productCode?: string;
  /** Product name for the header and image alt text. */
  title?: string;
  onClose: () => void;
}

type TransformState = { scale: number; x: number; y: number };
type Point = { x: number; y: number };
type LoadState = "loading" | "loaded" | "failed";

const INITIAL_TRANSFORM: TransformState = { scale: 1, x: 0, y: 0 };
const MIN_SCALE = 1;
const MAX_SCALE = 4.5;
const ZOOM_STEP = 0.5;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

const withRetryToken = (value: string, retryToken: number) => {
  const trimmed = (value || "").trim();
  if (!trimmed || trimmed.startsWith("data:")) return trimmed;
  try {
    const url = new URL(trimmed, "http://localhost");
    url.searchParams.set("retry", String(retryToken));
    return url.origin === "http://localhost" ? `${url.pathname}${url.search}` : url.toString();
  } catch {
    return trimmed;
  }
};

const uniquePhotos = (list: string[]) => {
  const seen = new Set<string>();
  return list.filter((value) => {
    const key = (value || "").trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/**
 * Product photo viewer: every photo of the product on one light stage, with
 * arrows, swipe, keyboard (← → + − Esc) and a thumbnail strip to move between
 * them, plus wheel / double-click / pinch zoom with drag-to-pan.
 */
export default function ImageModal({
  src,
  images,
  startIndex = 0,
  productCode,
  title,
  onClose,
}: ImageModalProps) {
  const [extraPhotos, setExtraPhotos] = useState<string[]>([]);
  const photos = useMemo(
    () => uniquePhotos(images && images.length ? images : [src, ...extraPhotos]),
    [extraPhotos, images, src]
  );
  const [index, setIndex] = useState(() =>
    images && images.length ? clamp(startIndex, 0, images.length - 1) : 0
  );
  const [direction, setDirection] = useState<1 | -1>(1);
  const [transform, setTransform] = useState<TransformState>(INITIAL_TRANSFORM);
  const [isDragging, setIsDragging] = useState(false);
  const [loadStates, setLoadStates] = useState<Record<string, LoadState>>({});
  const [retried, setRetried] = useState<Record<string, string>>({});

  const panelRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const thumbsRef = useRef<HTMLDivElement | null>(null);
  const pointersRef = useRef(new Map<number, Point>());
  const gestureRef = useRef<{
    mode: "pan" | "pinch" | "swipe";
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    startDistance: number;
    startScale: number;
  } | null>(null);

  const count = photos.length;
  const current = photos[clamp(index, 0, Math.max(0, count - 1))] || src;
  const displaySrc = retried[current] || current;
  const loadState = loadStates[displaySrc] || "loading";

  // Catalogue cards only know the main photo: the product's extra photos are
  // fetched once here, so the viewer can still show all of them.
  useEffect(() => {
    if ((images && images.length) || !productCode) return;
    const controller = new AbortController();
    void fetch(`/api/product-gallery?code=${encodeURIComponent(productCode)}`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : { images: [] }))
      .then((payload: { images?: Array<{ url?: string }> }) => {
        const urls = (payload.images || []).map((image) => image?.url || "").filter(Boolean);
        if (urls.length) setExtraPhotos(urls);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [images, productCode]);

  const clampOffset = useCallback((offset: Point, scale: number) => {
    if (scale <= 1) return { x: 0, y: 0 };
    const stage = stageRef.current;
    if (!stage) return offset;
    const rect = stage.getBoundingClientRect();
    const maxX = Math.max(0, (rect.width * scale - rect.width) / 2);
    const maxY = Math.max(0, (rect.height * scale - rect.height) / 2);
    return { x: clamp(offset.x, -maxX, maxX), y: clamp(offset.y, -maxY, maxY) };
  }, []);

  const resetTransform = useCallback(() => {
    gestureRef.current = null;
    setIsDragging(false);
    setTransform(INITIAL_TRANSFORM);
  }, []);

  const applyScale = useCallback(
    (nextValue: number, focal?: Point) => {
      setTransform((state) => {
        const scale = clamp(nextValue, MIN_SCALE, MAX_SCALE);
        if (scale === MIN_SCALE) return INITIAL_TRANSFORM;
        if (!focal || state.scale === scale) {
          return { scale, ...clampOffset({ x: state.x, y: state.y }, scale) };
        }
        const offset = {
          x: focal.x - ((focal.x - state.x) * scale) / state.scale,
          y: focal.y - ((focal.y - state.y) * scale) / state.scale,
        };
        return { scale, ...clampOffset(offset, scale) };
      });
    },
    [clampOffset]
  );

  const focalPoint = useCallback((clientX: number, clientY: number) => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const rect = stage.getBoundingClientRect();
    return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
  }, []);

  const go = useCallback(
    (step: 1 | -1) => {
      if (count < 2) return;
      setDirection(step);
      setIndex((value) => (value + step + count) % count);
      resetTransform();
    },
    [count, resetTransform]
  );

  const select = useCallback(
    (next: number) => {
      if (next === index) return;
      setDirection(next > index ? 1 : -1);
      setIndex(next);
      resetTransform();
    },
    [index, resetTransform]
  );

  // Keep the active thumbnail in view.
  useEffect(() => {
    const active = thumbsRef.current?.querySelector<HTMLElement>('[aria-current="true"]');
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [index]);

  // Warm the neighbours so arrows and swipes switch without a wait.
  useEffect(() => {
    if (count < 2) return;
    [photos[(index + 1) % count], photos[(index - 1 + count) % count]].forEach((url) => {
      if (!url || url.startsWith("data:")) return;
      const image = new window.Image();
      image.decoding = "async";
      image.src = url;
    });
  }, [count, index, photos]);

  const handleWheel = useCallback(
    (event: React.WheelEvent<HTMLDivElement>) => {
      const delta = event.deltaY < 0 ? 0.3 : -0.26;
      applyScale(transform.scale + delta, focalPoint(event.clientX, event.clientY));
    },
    [applyScale, focalPoint, transform.scale]
  );

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      event.currentTarget.setPointerCapture(event.pointerId);
      const points = [...pointersRef.current.values()];
      if (points.length === 2) {
        gestureRef.current = {
          mode: "pinch",
          startX: 0,
          startY: 0,
          originX: transform.x,
          originY: transform.y,
          startDistance: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) || 1,
          startScale: transform.scale,
        };
        return;
      }
      gestureRef.current = {
        mode: transform.scale > 1 ? "pan" : "swipe",
        startX: event.clientX,
        startY: event.clientY,
        originX: transform.x,
        originY: transform.y,
        startDistance: 0,
        startScale: transform.scale,
      };
      if (transform.scale > 1) setIsDragging(true);
    },
    [transform.scale, transform.x, transform.y]
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!pointersRef.current.has(event.pointerId)) return;
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const gesture = gestureRef.current;
      if (!gesture) return;
      if (gesture.mode === "pinch") {
        const points = [...pointersRef.current.values()];
        if (points.length < 2) return;
        const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
        const middle = focalPoint((points[0].x + points[1].x) / 2, (points[0].y + points[1].y) / 2);
        applyScale(gesture.startScale * (distance / gesture.startDistance), middle);
        return;
      }
      if (gesture.mode === "pan") {
        const offset = {
          x: gesture.originX + (event.clientX - gesture.startX),
          y: gesture.originY + (event.clientY - gesture.startY),
        };
        setTransform((state) => ({ ...state, ...clampOffset(offset, state.scale) }));
      }
    },
    [applyScale, clampOffset, focalPoint]
  );

  const handlePointerEnd = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const gesture = gestureRef.current;
      pointersRef.current.delete(event.pointerId);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (gesture?.mode === "swipe" && event.type === "pointerup") {
        const dx = event.clientX - gesture.startX;
        const dy = event.clientY - gesture.startY;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) go(dx < 0 ? 1 : -1);
      }
      if (pointersRef.current.size === 0) {
        gestureRef.current = null;
        setIsDragging(false);
      } else if (gesture?.mode === "pinch") {
        // One finger left after a pinch: continue as a pan from here.
        const [rest] = [...pointersRef.current.values()];
        gestureRef.current = {
          mode: "pan",
          startX: rest.x,
          startY: rest.y,
          originX: transform.x,
          originY: transform.y,
          startDistance: 0,
          startScale: transform.scale,
        };
      }
    },
    [go, transform.scale, transform.x, transform.y]
  );

  const handleDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (transform.scale > 1.05) {
        resetTransform();
        return;
      }
      applyScale(2.4, focalPoint(event.clientX, event.clientY));
    },
    [applyScale, focalPoint, resetTransform, transform.scale]
  );

  // Wheel zoom needs a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const block = (event: WheelEvent) => event.preventDefault();
    stage.addEventListener("wheel", block, { passive: false });
    return () => stage.removeEventListener("wheel", block);
  }, []);

  // Keyboard: Esc, arrows, zoom keys; Tab stays inside the dialog.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        go(1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        go(-1);
      } else if (event.key === "+" || event.key === "=") {
        applyScale(transform.scale + ZOOM_STEP);
      } else if (event.key === "-") {
        applyScale(transform.scale - ZOOM_STEP);
      } else if (event.key === "Tab" && panelRef.current) {
        const focusable = [...panelRef.current.querySelectorAll<HTMLElement>("button:not([disabled])")];
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [applyScale, go, onClose, transform.scale]);

  // Lock page scroll; move focus in, and back to the opener on close.
  useEffect(() => {
    const { body } = document;
    const previousOverflow = body.style.overflow;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    body.classList.add("catalog-image-modal-open");
    body.style.overflow = "hidden";
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      body.classList.remove("catalog-image-modal-open");
      body.style.overflow = previousOverflow;
      opener?.focus({ preventScroll: true });
    };
  }, []);

  const markLoaded = (url: string) => setLoadStates((states) => ({ ...states, [url]: "loaded" }));
  const handleError = () => {
    if (!retried[current]) {
      const retry = withRetryToken(current, 1);
      if (retry && retry !== current) {
        setRetried((map) => ({ ...map, [current]: retry }));
        return;
      }
    }
    setLoadStates((states) => ({ ...states, [displaySrc]: "failed" }));
  };

  const zoomPercent = Math.round(transform.scale * 100);
  const label = title ? `Фото товару: ${title}` : "Фото товару";

  const modalNode = (
    <motion.div
      className="image-viewer"
      onClick={onClose}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2 }}
    >
      <motion.div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="image-viewer-panel"
        onClick={(event) => event.stopPropagation()}
        initial={{ scale: 0.96, y: 18, opacity: 0 }}
        animate={{ scale: 1, y: 0, opacity: 1 }}
        transition={{ type: "spring", damping: 26, stiffness: 260 }}
      >
        <header className="image-viewer-bar">
          <div className="image-viewer-heading">
            {count > 1 ? (
              <span className="image-viewer-counter" aria-live="polite">
                {index + 1} <span aria-hidden="true">/</span>
                <span className="sr-only"> з </span> {count}
              </span>
            ) : null}
            <p className="image-viewer-title">{title || "Фото товару"}</p>
          </div>
          <div className="image-viewer-tools">
            <div className="image-viewer-zoom" role="group" aria-label="Масштаб">
              <button type="button" onClick={() => applyScale(transform.scale - ZOOM_STEP)} disabled={transform.scale <= MIN_SCALE} aria-label="Зменшити фото" title="Зменшити (−)">
                <Minus size={16} aria-hidden="true" />
              </button>
              <button type="button" className="image-viewer-zoom-value" onClick={resetTransform} disabled={transform.scale <= MIN_SCALE} aria-label="Скинути масштаб" title="Скинути масштаб">
                {zoomPercent}%
              </button>
              <button type="button" onClick={() => applyScale(transform.scale + ZOOM_STEP)} disabled={transform.scale >= MAX_SCALE} aria-label="Збільшити фото" title="Збільшити (+)">
                <Plus size={16} aria-hidden="true" />
              </button>
            </div>
            <button ref={closeRef} type="button" className="image-viewer-close" onClick={onClose} aria-label="Закрити перегляд фото" title="Закрити (Esc)">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div
          ref={stageRef}
          className="image-viewer-stage"
          data-zoomed={transform.scale > 1 ? "" : undefined}
          data-dragging={isDragging ? "" : undefined}
          onWheel={handleWheel}
          onDoubleClick={handleDoubleClick}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
        >
          {loadState !== "loaded" ? (
            <div className="image-viewer-status" aria-live="polite">
              {loadState === "failed" ? (
                <>
                  <strong>Фото не вдалося завантажити</strong>
                  <span>Спробуйте відкрити його ще раз трохи пізніше</span>
                </>
              ) : (
                <span className="image-viewer-spinner" aria-label="Завантаження фото" />
              )}
            </div>
          ) : null}

          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={displaySrc}
            src={displaySrc}
            alt={title ? `${title} — фото ${index + 1}` : `Фото товару ${index + 1}`}
            draggable={false}
            onLoad={() => markLoaded(displaySrc)}
            onError={handleError}
            className="image-viewer-image"
            data-direction={direction > 0 ? "next" : "prev"}
            data-loaded={loadState === "loaded" ? "" : undefined}
            style={{
              transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
              transition: isDragging ? "none" : undefined,
            }}
          />

          {count > 1 ? (
            <>
              <button type="button" className="image-viewer-arrow" data-side="prev" onClick={(event) => { event.stopPropagation(); go(-1); }} onPointerDown={(event) => event.stopPropagation()} aria-label="Попереднє фото" title="Попереднє (←)">
                <ChevronLeft size={22} aria-hidden="true" />
              </button>
              <button type="button" className="image-viewer-arrow" data-side="next" onClick={(event) => { event.stopPropagation(); go(1); }} onPointerDown={(event) => event.stopPropagation()} aria-label="Наступне фото" title="Наступне (→)">
                <ChevronRight size={22} aria-hidden="true" />
              </button>
            </>
          ) : null}

          <p className="image-viewer-hint" aria-hidden="true">
            {transform.scale > 1 ? "Перетягуйте, щоб роздивитися" : "Подвійний клік — збільшити"}
          </p>
        </div>

        {count > 1 ? (
          <div ref={thumbsRef} className="image-viewer-thumbs" role="group" aria-label="Усі фото товару">
            {photos.map((photo, photoIndex) => (
              <button
                key={photo}
                type="button"
                className="image-viewer-thumb"
                aria-current={photoIndex === index ? "true" : undefined}
                aria-label={`Фото ${photoIndex + 1} з ${count}`}
                onClick={() => select(photoIndex)}
              >
                {photo.startsWith("data:") ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={photo} alt="" className="product-gallery-thumbnail-image" />
                ) : (
                  <ProductGalleryThumbnail src={photo} alt="" />
                )}
              </button>
            ))}
          </div>
        ) : null}
      </motion.div>
    </motion.div>
  );

  if (typeof document === "undefined") return null;
  return createPortal(modalNode, document.body);
}
