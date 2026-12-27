# Blog and article reading

Mode: Read. Routes: `/blog` and `/blog/[slug]`.

Keep PartsON's navy, teal and Exo 2 identity (headings upright, never the italic display default). The surface reads as a workshop manual: a measuring-rule motif (minor ticks every 12px, major every 60px, mint on navy) marks the masthead and article hero bottoms, the top of the topic band, and every article H2. Article photography uses the existing text-free editorial WebP series; uploads keep their precedence. Published copy, dates, author links, metadata, structured data and administration remain the source of truth.

Index: a dark blueprint-grid masthead with a two-line H1 (second line mint) and a short introduction. The featured article overlaps the masthead edge, full-bleed photo with a left and bottom scrim and a mint pill CTA; on phones the photo sits above the copy. The story grid opens with one wide horizontal card (when more than three stories follow), then an open three/two/one-column rhythm. The topic section is a dark band of full-width rows (icon, name, description, CTA) with a teal sweep on hover, ending in the catalog bridge.

Article: full-width photographic hero with byline chips; on phones heading, deck and byline precede a complete 16:9 photo. Centered 720px reading column, 18px/17px text, larger lead paragraph, tick-mark list markers. The desktop contents column is sticky; the entry for the section being read gets aria-current="location" and a longer teal tick (computed from cached heading offsets in ArticleReadingProgress, no layout reads on scroll). Phones get a native disclosure.

Motion: one arrival per page (title lines rise out of a clip mask, the rule draws, the photo comes into focus from a light blur), then scroll-driven story image reveals and H2 rule draws under `@supports (animation-timeline: view())`. Content is fully visible by default; no opacity-based scroll reveals. Hover: photo zoom, mint line under story images, title underline sweep, arrow nudges, fine pointers only. `prefers-reduced-motion` removes movement and keeps color/state feedback.

Validation: TypeScript, targeted ESLint, whitespace check; browser checks at 320, 390, 768, 1440 and 1920px on both routes, viewport captures at several scroll positions (full-page captures show scroll-driven elements in their pre-entry state), contents tracking, reduced motion, horizontal overflow.
