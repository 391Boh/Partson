// Guides from the blog that answer the questions buyers have in a catalog
// group. Keyed by the exact 1C leaf group name; the group page links each one.
export type GroupBlogLink = { slug: string; title: string };

const HRM: GroupBlogLink = { slug: "remin-hrm-koly-minyaty-i-chomu-krashche-braty-komplekt", title: "Ремінь ГРМ: коли міняти і чому краще брати комплект" };
const FILTERS: GroupBlogLink = { slug: "filtry-na-to-maslyanyy-povitryanyy-salonnyy-palyvnyy-koly-minyaty", title: "Фільтри на ТО: масляний, повітряний, салонний, паливний — коли міняти" };
const BRAKES: GroupBlogLink = { slug: "halmivni-kolodky-i-dysky-koly-minyaty-ta-yak-vybraty", title: "Гальмівні колодки і диски: коли міняти та як вибрати" };
const SHOCKS: GroupBlogLink = { slug: "amortyzatory-oznaky-znosu-i-shcho-minyaty-razom-iz-nymy", title: "Амортизатори: ознаки зносу і що міняти разом із ними" };
const OIL: GroupBlogLink = { slug: "motorna-olyva-yak-pravylno-vybraty-maslo-dlya-dvyhuna-avtomobilya-xkptmq", title: "Як правильно вибрати масло для двигуна автомобіля" };
const WINTER: GroupBlogLink = { slug: "pidhotovka-avto-do-zymy-shcho-pereviryty-i-zaminyty", title: "Підготовка авто до зими: що перевірити й замінити" };
const GOLF_TO: GroupBlogLink = { slug: "to-volkswagen-golf-iv-i-skoda-octavia-shcho-minyaty", title: "ТО Volkswagen Golf IV і Skoda Octavia: що міняти і які запчастини підходять" };
const VIN: GroupBlogLink = { slug: "yak-pidibraty-zapchastynu-za-vin-kodom-oryhinal-chy-analoh", title: "Як підібрати запчастину за VIN-кодом: оригінал чи аналог" };

const BY_GROUP: Record<string, GroupBlogLink[]> = {
  "Комплекти/ Ремені ГРМ": [HRM, VIN],
  "Натяжний": [HRM],
  "Паразитний": [HRM],
  "Насос охолоджуючої рідини(Помпа)": [HRM],
  "Ремені клинові": [HRM],
  "Масляний фільтр": [FILTERS, GOLF_TO, OIL],
  "Повітряний фільтр(Повітря)": [FILTERS, GOLF_TO],
  "Фільтр салону (Салонний)": [FILTERS, GOLF_TO],
  "Фільтр палива (Паливний)": [FILTERS, GOLF_TO, WINTER],
  "Фільтр масляний AКПП": [FILTERS],
  "Гальмівні колодки": [BRAKES, VIN],
  "Гальмівні диски": [BRAKES],
  "Гальмівні барабани": [BRAKES],
  "Амортизатор підвіски": [SHOCKS],
  "Опора амортизатора(Подушка)": [SHOCKS],
  "Опорні підшипники": [SHOCKS],
  "Пилозахисний комплект(Пильники/Відбійники)": [SHOCKS],
  "Пружина амортизатора": [SHOCKS],
  "Моторне мастило(Масло)": [OIL],
  "Акумулятори": [WINTER],
  "Щітки склоочисника": [WINTER],
  "Ланцюги протиковзання": [WINTER],
  "Термостат": [WINTER],
  "Насос склоомивача": [WINTER],
};

export const getGroupBlogLinks = (groupLabel: string | null | undefined): GroupBlogLink[] =>
  BY_GROUP[(groupLabel || "").replace(/\s+/g, " ").trim()] || [];
