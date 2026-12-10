import { DARK_LOGOS } from "app/generated/dark-logos";

/**
 * Dark-surface variant of a car-brand or producer logo (transparent
 * background, dark ink lifted to light) for the directory heroes. Generated
 * by scripts/generate-dark-logos.ts; null when a logo has no variant.
 */
export function darkLogoFor(logoPath: string | null | undefined): string | null {
  if (!logoPath) return null;
  if (DARK_LOGOS[logoPath]) return DARK_LOGOS[logoPath];
  try {
    return DARK_LOGOS[decodeURIComponent(logoPath)] ?? null;
  } catch {
    return null;
  }
}
