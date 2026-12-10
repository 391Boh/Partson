// Cards first created by the VITOL feed that now belong to PartsON's own
// stock from another supplier. scripts/sync-vitol.ts leaves them completely
// alone: no price, group or description writes, and no "VITOL has it" flag.
// 10.12.2026: ELEGANT snow chains KN-40…KN-130 and bracelets NLE-18…NLE-42.
export const VITOL_PINNED_PRICE_CODES: ReadonlySet<string> = new Set([
  "РТ-00002067", // KN40
  "РТ-00002068", // KN50
  "РТ-00002077", // KN60
  "РТ-00002074", // KN70
  "РТ-00006374", // KN80
  "РТ-00006869", // KN90
  "РТ-00002075", // KN100
  "РТ-00002065", // KN110
  "РТ-00002076", // KN120
  "РТ-00002078", // KN130
  "РТ-00002071", // NLE-18
  "РТ-00002072", // NLE-22
  "РТ-00002073", // NLE-26
  "РТ-00002088", // NLE-30
  "РТ-00002089", // NLE-34
  "РТ-00002087", // NLE-38
  "РТ-00002090", // NLE-42
]);
