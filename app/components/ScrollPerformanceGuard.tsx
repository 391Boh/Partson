"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

// Versioned because the old mode completely froze component parallax. The
// current mode keeps it visible at a capped cadence, so old measurements are
// no longer representative after the lighter transform tuning.
// v3: v2 sessions were flagged by one-off main-thread stalls (sections
// mounting during the first scroll), which hid the homepage scroll effects on
// fast machines for the rest of the session.
const STORAGE_KEY = "partson:reduced-scroll-effects:v3";
// Was 1400ms: on genuinely weak hardware the first scroll gesture of the
// session always ran at full quality for the whole sampling window before
// this could react — the very stutters it exists to prevent. Shortened so
// the fallback (devices that pass the synchronous hardware check below but
// are still slow — thermal throttling, a busy background tab) reacts faster;
// 10 samples is still easily reached inside 900ms at any frame rate worth
// distinguishing.
const SAMPLE_DURATION_MS = 900;
const SLOW_FRAME_MS = 28;
const SLOW_FRAME_LIMIT = 4;
// A real budget problem drops frames throughout the gesture, not in a burst.
const SLOW_FRAME_SHARE = 0.25;
// Longer gaps are main-thread work (a section mounting, a chunk evaluating),
// which the reduced mode cannot fix — not evidence of a weak GPU.
const MAX_SAMPLED_FRAME_MS = 150;
// Cheap, synchronous, no-scroll-needed pre-check for hardware that's all but
// certain to struggle: low core count or low RAM. Catches the case the frame
// sampler structurally can't — a weak device's *first* scroll of the session,
// before any frames have even been measured. `deviceMemory` is Chromium-only
// (undefined elsewhere); `hardwareConcurrency` is universal but absent means
// "unknown," not "fast," so an undefined value never trips this on its own.
// Conservative on purpose — plenty of perfectly capable mid-range laptops
// report 4 logical cores, so that alone isn't "weak." 2 or fewer is a much
// safer signal to act on without a real frame-time sample backing it up.
const LOW_CORE_COUNT = 2;
const LOW_DEVICE_MEMORY_GB = 4;

const isLikelyWeakDevice = () => {
  const cores = navigator.hardwareConcurrency;
  if (typeof cores === "number" && cores > 0 && cores <= LOW_CORE_COUNT) return true;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (typeof memory === "number" && memory > 0 && memory <= LOW_DEVICE_MEMORY_GB) return true;
  return false;
};

/**
 * Keeps the visual quality adaptive instead of assuming every desktop GPU can
 * composite the same number of masks, filters and transformed layers. The
 * Samples successive gestures until a reduced budget is needed. A smooth
 * hero must not mask frame drops in the heavier sections further down.
 * Writes no React state and never touches layout.
 */
export default function ScrollPerformanceGuard() {
  // A smooth first route cannot establish the budget for a later product grid.
  const pathname = usePathname();
  useEffect(() => {
    // The homepage uses static section backgrounds. Sampling its first lazy
    // mounts as GPU load adds a frame loop and a document-wide restyle without
    // helping that work. Keep adaptive motion for routes that use parallax.
    if (pathname === "/") return;
    const root = document.documentElement;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Measure the browser's actual budget in development too: local visitors
    // need the same smooth scrolling, and reduced mode retains parallax.
    root.classList.remove("reduce-scroll-effects");

    try {
      if (window.sessionStorage.getItem(STORAGE_KEY) === "1") {
        root.classList.add("reduce-scroll-effects");
        return;
      }
    } catch {}

    // Small screens can also struggle: apply the same measured budget on
    // mobile instead of excluding the devices most sensitive to dropped frames.
    if (isLikelyWeakDevice()) {
      root.classList.add("reduce-scroll-effects");
      try {
        window.sessionStorage.setItem(STORAGE_KEY, "1");
      } catch {}
      return;
    }

    let raf = 0;
    let startedAt = 0;
    let previousFrame = 0;
    let slowFrames = 0;
    let samples = 0;
    let sampling = false;
    let finished = false;
    let classObserver: MutationObserver | null = null;

    const reduceEffects = () => {
      root.classList.add("reduce-scroll-effects");
      try {
        window.sessionStorage.setItem(STORAGE_KEY, "1");
      } catch {}
    };

    const finish = () => {
      if (finished) return;
      sampling = false;
      if (raf) cancelAnimationFrame(raf);

      if (samples >= 10 && slowFrames >= Math.max(SLOW_FRAME_LIMIT, samples * SLOW_FRAME_SHARE)) {
        finished = true;
        window.removeEventListener("scroll", startSampling);
        // The class restyles the whole document (~1300 elements, ~100 ms on
        // a slow phone). Adding it while the sampled gesture is still moving
        // put that stall into the very first scroll of the visit, so wait
        // until LayoutHost clears html.is-scrolling at the end of the gesture.
        if (!root.classList.contains("is-scrolling")) {
          reduceEffects();
          return;
        }
        classObserver = new MutationObserver(() => {
          if (root.classList.contains("is-scrolling")) return;
          classObserver?.disconnect();
          classObserver = null;
          reduceEffects();
        });
        classObserver.observe(root, { attributes: true, attributeFilter: ["class"] });
      }
    };

    const sample = (now: number) => {
      if (!sampling) return;
      if (previousFrame > 0) {
        const delta = now - previousFrame;
        // Hidden tabs and long one-off stalls say nothing about the
        // compositing budget the reduced mode trades away.
        if (document.visibilityState === "visible" && delta < MAX_SAMPLED_FRAME_MS) {
          samples += 1;
          if (delta > SLOW_FRAME_MS) slowFrames += 1;
        }
      }
      previousFrame = now;

      if (now - startedAt >= SAMPLE_DURATION_MS) {
        finish();
        return;
      }
      raf = requestAnimationFrame(sample);
    };

    function startSampling() {
      if (sampling || finished) return;
      sampling = true;
      startedAt = performance.now();
      previousFrame = 0;
      slowFrames = 0;
      samples = 0;
      raf = requestAnimationFrame(sample);
    }

    window.addEventListener("scroll", startSampling, { passive: true });
    return () => {
      finished = true;
      sampling = false;
      if (raf) cancelAnimationFrame(raf);
      classObserver?.disconnect();
      window.removeEventListener("scroll", startSampling);
    };
  }, [pathname]);

  return null;
}
