import type { Metadata } from "next";

// 1200×630 JPEG (~105 KB). The previous 600 KB PNG was over WhatsApp's
// ~300 KB preview limit.
const DEFAULT_IMAGE = {
  url: "/opengraph-partson-v4.jpg",
  width: 1200,
  height: 630,
  alt: "PartsON - автозапчастини",
};

export const STORE_PHONE_DISPLAY = "+38 (063) 421-18-51";
export const STORE_PHONE_TEL = "+380634211851";
export const STORE_ADDRESS = "Львів, вул. Перфецького, 8";
// The seller of record: shown in the footer and the public offer, and must
// match the merchant details registered with the payment provider (LiqPay).
export const SELLER_NAME = "ФОП Романюк Роман Мирославович";
export const SELLER_TAX_ID = "2790712258";
export const SELLER_EMAIL = "romaniukbboogg@gmail.com";
export const SEO_DESCRIPTION_MAX_LENGTH = 160;
// Google has no fixed title character limit (it truncates by rendered width),
// but 60 characters is a useful editorial target for common result layouts.
// The root layout's "%s | PartsON" template adds 10 characters, so reserve
// that space when composing variable category and producer titles.
export const SEO_TITLE_MAX_LENGTH = 60;
const TITLE_TEMPLATE_SUFFIX_LENGTH = " | PartsON".length;

const BASE_KEYWORDS = ["PartsON", "автозапчастини"];

const mergeKeywords = (...groups: Array<Array<string | null | undefined> | undefined>) => {
  const seen = new Set<string>();

  return groups
    .flatMap((group) => group ?? [])
    .map((item) => (item || "").replace(/\s+/g, " ").trim())
    .filter((item) => {
      if (!item) return false;
      const key = item.toLocaleLowerCase("uk-UA");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
};

const titleIncludesBrand = (title: string) => /(^|\W)partson(\W|$)/iu.test(title);

// Appends `suffix` to `base` only if the result still clears the title
// budget once the layout's " | PartsON" template is applied — otherwise
// falls back to the bare base rather than risk a Google-truncated title.
// Use for any title built from a variable-length name (brand, producer,
// category) plus a fixed decorative tail, since the tail is the part that's
// safe to drop and the name is the part search results actually need.
export const buildAdaptiveSeoTitle = (
  base: string,
  suffix: string,
  maxLength: number = SEO_TITLE_MAX_LENGTH
) => {
  const budget = maxLength - TITLE_TEMPLATE_SUFFIX_LENGTH;
  const full = `${base}${suffix}`;
  return full.length <= budget ? full : base;
};

// Like buildAdaptiveSeoTitle, but tries several tails from most to least
// descriptive (e.g. " — купити, ціни у Львові", then " — купити, ціни") so a
// long name loses only part of its commercial tail instead of all of it.
export const buildFirstFittingSeoTitle = (
  base: string,
  suffixes: readonly string[],
  maxLength: number = SEO_TITLE_MAX_LENGTH
) => {
  const budget = maxLength - TITLE_TEMPLATE_SUFFIX_LENGTH;
  return suffixes.map((suffix) => `${base}${suffix}`).find((title) => title.length <= budget) ?? base;
};

// Lower-cases only the leading letter so a catalog label reads naturally
// mid-sentence ("Гальмівні колодки" → "гальмівні колодки") while acronyms
// survive ("ГРМ комплект" stays as is, "Датчик ABS" → "датчик ABS").
export const lowerFirstSeoWord = (value: string) => {
  const [first = "", second = ""] = Array.from(value);
  const secondIsCapital =
    second.toLocaleUpperCase("uk-UA") === second &&
    second.toLocaleLowerCase("uk-UA") !== second;
  if (!first || secondIsCapital) return value;
  return first.toLocaleLowerCase("uk-UA") + value.slice(first.length);
};

// Remove repeated site-name suffixes without changing product/vehicle identity.
export const normalizeSeoTitle = (value: string) => {
  let title = value.replace(/\s+/g, " ").trim();
  while (/\s*[|–—-]\s*PartsON$/iu.test(title)) {
    title = title.replace(/\s*[|–—-]\s*PartsON$/iu, "").trim();
  }
  // Repeated hierarchy nodes sometimes arrive as "Фільтри — Фільтри".
  // Compare entire segments to preserve model years and article numbers.
  const seen = new Set<string>();
  title = title.split(/(\s+[|—–]\s+)/u).reduce((result, part, index, parts) => {
    if (index % 2 === 1) return result;
    const key = part.toLowerCase();
    if (seen.has(key)) return result;
    seen.add(key);
    return result ? result + parts[index - 1] + part : part;
  }, "");
  if (titleIncludesBrand(title) || title.length + TITLE_TEMPLATE_SUFFIX_LENGTH > SEO_TITLE_MAX_LENGTH) {
    return fitSeoTitle(title);
  }
  return `${title} | PartsON`;
};

// Shortens a title to `maxLength` at the last whole clause (" — ", ": ",
// ", ", " і ", " та ") or, failing that, the last whole word — never with
// "…" and never mid-word: Google clips long titles with its own ellipsis,
// and a title cut by us reads as broken in results.
// "Фільтри на ТО: масляний, повітряний, салонний, паливний — коли міняти"
// → "Фільтри на ТО: масляний, повітряний, салонний, паливний".
const TITLE_CLAUSE_BREAKS = [" — ", " – ", " | ", ": ", "; ", ", ", " і ", " та ", " й ", " або "];
// Words that cannot end a title: "…ознаки зносу і" → "…ознаки зносу".
const TITLE_DANGLING_TAIL = /(?:\s+(?:і|й|та|або|для|з|із|зі|в|у|на|до|від|по|чи|а|—|–|-))+$/iu;
const tidyTitleEnd = (text: string) =>
  text.replace(/[\s,;:|—–-]+$/u, "").replace(TITLE_DANGLING_TAIL, "").replace(/[\s,;:|—–-]+$/u, "");
export function fitSeoTitle(value: string, maxLength: number = SEO_TITLE_MAX_LENGTH) {
  let title = value.replace(/\s+/g, " ").trim();
  if (title.length <= maxLength) return title;
  // The store's own name is the first thing to give way: "…— графік
  // магазину PartsON" → "…— графік магазину", not the whole clause.
  const unbranded = title.replace(/[\s|—–-]*PartsON$/iu, "").trim();
  if (unbranded && unbranded.length <= maxLength) return tidyTitleEnd(unbranded);
  title = unbranded || title;
  const head = title.slice(0, maxLength + 1);
  let clause = -1;
  for (const separator of TITLE_CLAUSE_BREAKS) clause = Math.max(clause, head.lastIndexOf(separator));
  if (clause >= maxLength * 0.55) return tidyTitleEnd(title.slice(0, clause));
  const space = head.lastIndexOf(" ");
  return tidyTitleEnd(title.slice(0, space > 0 ? space : maxLength));
}

// Strip a copy of the heading only when another complete description follows.
// Never remove a matching SKU, vehicle model or a word inside a sentence.
const descriptionForTitle = (text: string, title: string) => {
  const sentences = text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+(?=[A-ZА-ЯІЇЄҐ])/u);
  const unique = [...new Set(sentences)];
  const heading = title.replace(/\s*\|\s*PartsON$/iu, "").trim().toLowerCase();
  if (unique.length > 1 && unique[0].replace(/[.!?]$/u, "").toLowerCase() === heading) unique.shift();
  return trimSeoDescription(unique.join(" "));
};

export const trimSeoDescription = (
  value: string,
  maxLength = SEO_DESCRIPTION_MAX_LENGTH
) => {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;

  // Reserve one character for the ellipsis. Previously the text itself could
  // reach maxLength and then `…` made the final meta description 161 chars.
  const contentMaxLength = Math.max(1, maxLength - 1);
  const truncated = normalized.slice(0, contentMaxLength + 1);
  const lastSentenceBreak = Math.max(
    truncated.lastIndexOf(". "),
    truncated.lastIndexOf("! "),
    truncated.lastIndexOf("? ")
  );
  // A complete sentence is preferable to an editorially unfinished snippet.
  if (lastSentenceBreak >= Math.floor(contentMaxLength * 0.3)) {
    return normalized.slice(0, lastSentenceBreak + 1).trim();
  }
  const lastSpace = truncated.lastIndexOf(" ");
  const cutAt =
    lastSentenceBreak >= Math.floor(contentMaxLength * 0.58)
      ? lastSentenceBreak + 1
      : lastSpace >= Math.floor(contentMaxLength * 0.7)
        ? lastSpace
        : contentMaxLength;

  const content = normalized
    .slice(0, Math.min(cutAt, contentMaxLength))
    .replace(/[,:;\s]+$/u, "")
    .trim();

  return `${content}…`;
};

// Returns the first candidate that fits the description budget whole, so a
// long variant can give up a list item or a tail clause instead of being cut
// mid-sentence with "…". Candidates go from richest to plainest; when none
// fits, the last one is trimmed as usual.
export const pickFittingSeoDescription = (
  candidates: readonly string[],
  maxLength = SEO_DESCRIPTION_MAX_LENGTH
) => {
  const normalized = candidates.map((value) => value.replace(/\s+/g, " ").trim()).filter(Boolean);
  return (
    normalized.find((value) => value.length <= maxLength) ??
    trimSeoDescription(normalized[normalized.length - 1] ?? "", maxLength)
  );
};

// Every meta description used to lead (appendSeoContact) or close
// (appendSeoContactLast) with the store's address and phone number, so a
// cut-off search snippet always showed contact info. That traded away 35%+ of
// the 160-character budget on every single page for boilerplate repeated
// verbatim site-wide — competitors' snippets lead with the page's own value
// proposition/keywords instead, which is what actually drives organic CTR.
// Decision: drop the contact line from descriptions entirely. The address and
// phone number still reach Search through the Organization/AutoPartsStore
// JSON-LD (structured, machine-readable, and doesn't cost snippet space) and
// remain visible in the on-page UI. Both names are kept as thin wrappers —
// only around 30 call sites reference them for historical "lead" vs. "trail"
// contact placement, a distinction that no longer applies — so nothing else
// has to change.
export const appendSeoContact = (
  value: string,
  maxLength = SEO_DESCRIPTION_MAX_LENGTH
) => trimSeoDescription(value, maxLength);

export const appendSeoContactLast = appendSeoContact;

type BuildPageMetadataOptions = {
  title: string;
  description: string;
  canonicalPath: string;
  keywords?: string[];
  // `null` leaves og/twitter images to the segment's opengraph-image /
  // twitter-image file (explicit images here would override those cards).
  image?: {
    url: string;
    width?: number;
    height?: number;
    alt?: string;
  } | null;
  openGraphTitle?: string;
  openGraphDescription?: string;
  twitterTitle?: string;
  twitterDescription?: string;
  type?: "website" | "article";
  index?: boolean;
  follow?: boolean;
  icons?: Metadata["icons"];
};

export const buildPageMetadata = ({
  title,
  description,
  canonicalPath,
  keywords = [],
  image = DEFAULT_IMAGE,
  openGraphTitle,
  openGraphDescription,
  twitterTitle,
  twitterDescription,
  type = "website",
  index = true,
  follow = true,
  icons,
}: BuildPageMetadataOptions): Metadata => {
  const pageTitle = normalizeSeoTitle(title);
  const socialTitle = openGraphTitle ? normalizeSeoTitle(openGraphTitle) : pageTitle;
  const cardTitle = twitterTitle ? normalizeSeoTitle(twitterTitle) : socialTitle;
  const normalizedDescription = descriptionForTitle(description, pageTitle);
  const normalizedOpenGraphDescription = openGraphDescription
    ? descriptionForTitle(openGraphDescription, socialTitle)
    : normalizedDescription;
  const normalizedTwitterDescription = twitterDescription
    ? descriptionForTitle(twitterDescription, cardTitle)
    : normalizedOpenGraphDescription;

  return {
    // The root layout appends "| PartsON" through its title template. Pages
    // that already name the brand need an absolute title to avoid output such
    // as "PartsON ... | PartsON" in search results.
    title: { absolute: pageTitle },
    description: normalizedDescription,
    category: "auto parts",
    authors: [{ name: "PartsON" }],
    creator: "PartsON",
    publisher: "PartsON",
    alternates: {
      canonical: canonicalPath,
      languages: {
        "uk-UA": canonicalPath,
        "x-default": canonicalPath,
      },
    },
    keywords: mergeKeywords(keywords, BASE_KEYWORDS),
    openGraph: {
      type,
      locale: "uk_UA",
      url: canonicalPath,
      siteName: "PartsON",
      title: socialTitle,
      description: normalizedOpenGraphDescription,
      ...(image
        ? {
            images: [
              {
                url: image.url,
                // The shared site card always carries its dimensions, even
                // when a page passes only the URL and alt text: without
                // og:image:width/height Facebook and messengers often show a
                // first share with no picture.
                ...((image.width ?? (image.url === DEFAULT_IMAGE.url ? DEFAULT_IMAGE.width : 0))
                  ? { width: image.width ?? DEFAULT_IMAGE.width }
                  : {}),
                ...((image.height ?? (image.url === DEFAULT_IMAGE.url ? DEFAULT_IMAGE.height : 0))
                  ? { height: image.height ?? DEFAULT_IMAGE.height }
                  : {}),
                ...(image.url === DEFAULT_IMAGE.url ? { type: "image/jpeg" } : {}),
                alt: image.alt ?? DEFAULT_IMAGE.alt,
              },
            ],
          }
        : {}),
    },
    twitter: {
      card: "summary_large_image",
      title: cardTitle,
      description: normalizedTwitterDescription,
      ...(image ? { images: [{ url: image.url, alt: image.alt ?? DEFAULT_IMAGE.alt }] } : {}),
    },
    ...(icons ? { icons } : {}),
    other: {
      "geo.region": "UA-46",
      "geo.placename": "Львів",
      "business:contact_data:locality": "Львів",
      "business:contact_data:country_name": "Україна",
    },
    robots: {
      index,
      follow,
      "max-image-preview": "large",
      googleBot: {
        index,
        follow,
        "max-image-preview": "large",
        "max-snippet": -1,
        "max-video-preview": -1,
      },
    },
  };
};
