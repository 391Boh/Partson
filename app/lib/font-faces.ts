// Define faces once in the server head. Repeating them in both critical and
// deferred CSS restarts font-display timing and can swap metrics after paint.
export const FONT_FACE_CSS = `@font-face {
  font-family: "Exo 2";
  src: url("/fonts/exo2-variable.woff2") format("woff2-variations");
  font-style: normal;
  font-weight: 400 900;
  /* Avoid a late metric-changing font swap after the hero has painted. The
     font is preloaded in layout.tsx, so it is still used on normal loads; on
     a very slow connection the stable system fallback wins for this visit. */
  font-display: optional;
  /* Only request the second file for glyphs it adds to the UI subset.
     For example neither file contains ₴ or →, so use system fallback. */
  unicode-range: U+0180-03FF, U+0460-048F, U+0492-052F, U+1E00-1EFF, U+2070-2089, U+2113, U+2126, U+212E, U+2202, U+2205-2206, U+220F, U+2211, U+2215, U+2219-221A, U+221E, U+222B, U+2248, U+2260, U+2264-2265, U+25CA, U+FB01-FB02, U+1FA9D;
}

/* The homepage only needs Latin/Cyrillic and punctuation. Other scripts
   remain available from the complete face above, fetched only when used. */
@font-face {
  font-family: "Exo 2";
  src: url("/fonts/exo2-ui-v1.woff2") format("woff2-variations");
  font-style: normal;
  font-weight: 400 900;
  font-display: optional;
  unicode-range: U+0000-017F, U+0400-045F, U+0490-0491, U+2000-206F, U+20A0-20CF, U+2116, U+2122, U+2212, U+FEFF, U+FFFD;
}

`;
