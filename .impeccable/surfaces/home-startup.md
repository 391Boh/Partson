# Homepage startup

Mode: Operate. Scope: the loading and first-paint experience on `/`, preserving the current PartsON hero, catalogue journeys and visual identity.

The hero remains server-rendered and readable on the first paint. A single 520ms vertical settling gesture with a gentle 92% to 100% opacity arrival replaces separately delayed blur, pop and opacity entrances. Titles, descriptions and actions never wait for this animation to become visible. The preloaded static storefront photo settles in 700ms without animating opacity. Reduced motion keeps the presentation static.

The streamed highlights fallback remains useful through its blog and service links, but does not download a temporary generic article photograph before the published article arrives. Actual editorial covers use the existing responsive WebP sources. Neighbour warming selects the same responsive source as the visible cover and uses low fetch priority; Save-Data and slow connections skip speculative downloads. Automatic rotation pauses for reduced motion, hidden pages, Save-Data and slow connections. Manual controls remain available.

Catalogue placeholders use the upcoming section title, a quiet loading track and a responsive six-tile preview. Slot dimensions remain unchanged. Content uses a 360ms opacity / 440ms six-pixel transform transition instead of a replayable entrance keyframe; leaving the scrolling state cannot return ready content to zero opacity. A visibility observer runs the small loading-track animation only while the pending section intersects the viewport, pauses it during scrolling, and disconnects when the section becomes ready. Save-Data and reduced motion keep it static. Existing bounded mounting, CSS readiness, error recovery and distant-module deferral remain intact.

The static new-arrivals section uses its real layout from first paint rather than an estimated content-visibility height; image dimensions and native lazy loading remain in place. This removes the measured decorative movement when its estimated height was replaced on desktop.

Validation artifacts: `output/home-startup/`. Local cold-cache browser measurements use a 70ms network delay, 750KB/s download throughput and 4× CPU slowdown. They are development-server diagnostics, not production CWV results. Browser checks cover 320, 390, 768 and 1440px, readable first-screen content, no overflow, visible/offscreen loading, reduced motion and client errors. Existing deferred-loading and stylesheet-startup regressions, TypeScript, targeted ESLint and production CSS compilation are checked.

Measurement limits: development recompilation varied TTFB from under a second to 13 seconds across captures, so these runs do not establish a production LCP improvement. The mobile published cover selection changed from the 960px file (24,542 bytes before transfer overhead) to the 640px file (12,648 bytes). The temporary overview image request is eliminated.

## Continuity and no-flash finish

Stopping scroll previously restored the ready section’s entrance animation after the scroll guard had set animation to none, replaying it from zero opacity. State transitions now retain the final visible values when that guard is removed.

A new article/service photo receives one 480ms reveal only when its resource completed after hydration. Already downloaded photos, repeated load events and the existing carousel materialisation do not acquire a second fade. Reduced motion skips the reveal; changing that preference cancels an active reveal. No foreground is gated on photo loading.

Regression coverage: `scripts/test-home-reveal-stability.mjs` is included in the browser suite. It verifies repeated scroll/stop cycles never dim ready content or shift the following block, cached images stay visible, newly arrived images reveal once and reduced motion remains static. The live homepage also passes delayed-full-CSS and delayed-photo checks at 390/1440px: typography stays identical, each first-screen entrance runs once, and there is no horizontal overflow or client exception. Captures: `output/home-no-flash/`.


## Scroll finish (30.11)

Homepage atmosphere gradients, decorative image filters, and full-section shadows are static across scroll/stop/hover states. Per-control feedback stays active. The GPU-budget sampler skips `/`, where these static surfaces need no continuous diagnostic frame loop; other routes retain adaptive parallax. Code warms near each catalogue slot, but an unseen slot does not mount during a gesture. Its bounded visible wait begins at viewport entry; paused scrolling may still prepare unseen sections. Existing spacing, readiness/error behavior, and reduced-motion support remain intact. `test-home-scroll-paint.mjs` protects these paint invariants in the browser suite. See `docs/home-scroll-effects.md` for local CPU ×4 measurements and their limits.

The server preview of blog highlights has a 500ms initial budget, so a cold Firestore query cannot hold DOMContentLoaded and deferred styles open for eight seconds. Late reads remain shared through the preview cache; client recovery runs only when the block is in view, after page load in an idle slot. A successful server preview needs no recovery request. `test-home-highlights-stream.mjs` protects the bounded stream and reuse of late results. See `docs/performance/page-startup-2026-11-30.md` for the production-preview measurements and limits.

The 2026-12-01 typography pass keeps the server-rendered H1 and existing font files. Static gradient accents and a thin contour replace the heavier heading shadow stack; descriptions use a shared readable scale. No additional font, image or animation is loaded. See `home-typography.md` for the pinned text treatment and verification.

## TBT pass (12.12.2026)

Picker HTML remains server-rendered; individual Suspense gates defer their browser imports and hydration until proximity or intent. Keep native directory links in the streamed fallback, including without JavaScript. Retain an early button click until its handlers mount and clear gate listeners on navigation. The complete homepage stylesheet is now `home.<hash>.css`; client navigation to another surface adds the full site stylesheet before revealing it. Do not make the full site sheet eager on the homepage again.

View-timeline entrance effects attach only while their section is visible. Winter decoration also requires actual viewport intersection. Picker border/shadow changes are static; animated feedback uses composited properties. Server tiles cannot start paint transitions while waiting for hydration. Winter cut-outs and the service photograph use responsive image optimization. Typography, source images, real catalogue data and existing flows are preserved. See `docs/performance/home-tbt-2026-12-12.md` for paired Lighthouse results, trace limits and regression coverage.
