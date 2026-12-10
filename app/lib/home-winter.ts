import { buildGroupItemPath } from "./catalog-links";
import { buildPlainSeoSlug } from "./seo-slug";

// Homepage winter showcase. Each card links to a real 1C group page or a
// catalog search; `code` is the real product whose photo the generator
// (scripts/generate-home-winter-images.ts) snapshots for the card.
export type HomeWinterCard = { title: string; about: string; href: string; code: string };

const groupHref = (section: string, group: string) =>
  buildGroupItemPath(buildPlainSeoSlug(section), buildPlainSeoSlug(group));
const searchHref = (query: string) => `/katalog?search=${encodeURIComponent(query)}&filter=all`;

export const HOME_WINTER_CARDS: HomeWinterCard[] = [
  {
    title: "Ланцюги протиковзання",
    about: "KN, NLE та 4WD — для легковиків і позашляховиків",
    href: groupHref("Аксесуари", "Ланцюги протиковзання"),
    code: "РТ-00002067",
  },
  {
    title: "Акумулятори",
    about: "Пусковий струм для морозного ранку",
    href: groupHref("Електрика та електроніка", "Акумулятори"),
    code: "РТ-00006517",
  },
  {
    title: "Пуско-зарядні пристрої",
    about: "Запуск двигуна без «прикурювання»",
    href: searchHref("Пуско-зарядний пристрій"),
    code: "РТ-00004134",
  },
  {
    title: "Зимовий омивач",
    about: "Незамерзаюча рідина до −20 °C",
    href: searchHref("Омивач скла зимовий"),
    code: "РТ-00005643",
  },
  {
    title: "Щітки склоочисника",
    about: "Безкаркасні щітки, що не примерзають",
    href: groupHref("Склоочисники та омивачі", "Щітки склоочисника"),
    code: "00-00005113",
  },
  {
    title: "Автономні обігрівачі",
    about: "Тепло в салоні й кабіні без роботи двигуна",
    href: searchHref("Обігрівач автономний"),
    code: "РТ-00002372",
  },
];

export const HOME_WINTER_LINKS: Array<{ label: string; href: string }> = [
  { label: "Буксирувальні троси", href: searchHref("Трос буксирувальний") },
  { label: "Аварійний набір водія", href: groupHref("Аксесуари", "Аварійний набір водія") },
  { label: "Як підготувати авто до зими", href: "/blog/pidhotovka-avto-do-zymy-shcho-pereviryty-i-zaminyty" },
];

// The showcase appears from mid-November to mid-March (inclusive), Kyiv time.
export const isWinterSeason = (date = new Date()) => {
  const [month, day] = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Kyiv", month: "numeric", day: "numeric",
  }).formatToParts(date).filter((part) => part.type !== "literal").map((part) => Number(part.value));
  return month === 12 || month === 1 || month === 2 || (month === 11 && day >= 15) || (month === 3 && day <= 15);
};
