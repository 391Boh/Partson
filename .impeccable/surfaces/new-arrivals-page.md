---
version: 1
slug: new-arrivals-page
primary_target: app/nove-nadkhodzhennya/page.tsx
related_targets: [app/globals.css]
---

# New product groups

Mode: Persuade. The PartsON navy/mint hero uses real static catalogue photographs. Twenty-two groups form three readable collections with direct filtered-catalogue links; all collection jump links remain visible on phones without a horizontal rail. Keep the existing Ukrainian group names and exact section/group filters, static image dimensions, high-contrast type, breadcrumb and FAQ schema.

The hero and all category links render without live catalogue or photo requests. Optional in-stock products stream below the collections inside Suspense and do not block navigation; show an honest catalogue availability note when the data/rate is unavailable. Product pixels and catalogue assets stay unchanged. Native anchors and details work without client JavaScript. Verify desktop, phone, 320px boundaries, all 22 destinations, hero photos, FAQ and one h1. Brands use the darker secondary-text token for contrast.

The arrivals-specific critical stylesheet renders the page before the full storefront sheet. Group destinations warm on hover/focus/press intent; displaying the 22 links must not start 22 catalogue requests. The shared startup regression checks delayed full styles, cached critical CSS, stable content and bounded speculation at 390/1440px.
