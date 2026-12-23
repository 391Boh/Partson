// Title, description, H1 and intro for /manufacturers/[slug].
//
// Everything is derived from the brand's real assortment (its catalogue
// groups and their product counts), never from a guess about the brand:
// - a narrow brand (one direction holds most products) names its concrete
//   goods: "KYB — амортизатори підвіски і пружини амортизатора";
// - a multi-category brand gets 2–3 representative directions plus, in the
//   description and H1, a general assortment name: "VITOL — автоаксесуари й
//   автохімія";
// - selection advice is added only when it fits the dominant direction and
//   that direction holds most of the assortment (no wiper-length advice on a
//   BOSCH page that also sells batteries and filters).
import { selectionTip } from "app/lib/catalog-seo-advice";
import { pickFittingSeoDescription, SEO_TITLE_MAX_LENGTH } from "app/lib/seo-metadata";

type CountedLabel = { label: string; productCount: number };
export type ManufacturerSeoGroup = CountedLabel & { subgroups?: readonly CountedLabel[] };

type Domain = "parts" | "tool" | "accessory" | "chemistry" | "light" | "wiper";

type GroupInfo = {
  // Nominative plural, lower-case, reads mid-sentence.
  phrase: string;
  domain: Domain;
  // Groups of one family merge into one direction ("масляні та паливні
  // фільтри", "ручний і будівельний інструмент").
  family?: "filter" | "tool" | "cable" | "bearing";
  // Adjective used inside a merged family.
  adjective?: string;
  // Compact form for titles: "чохли" for "чохли на кермо й сидіння".
  short?: string;
};

const g = (phrase: string, domain: Domain = "parts", extra: Partial<GroupInfo> = {}): GroupInfo => ({ phrase, domain, ...extra });

const cable = (part: string) => g(`троси ${part}`, "parts", { family: "cable" });
const bearing = (kind: string) => g(`${kind} підшипники`, "parts", { family: "bearing", adjective: kind });

// Catalogue group label (as 1C names it) → how it reads in text.
const GROUPS: Record<string, GroupInfo> = {
  "ручний інструмент": g("ручний інструмент", "tool", { family: "tool", adjective: "ручний" }),
  "інструмент для ремонту авто": g("інструмент для ремонту авто", "tool", { family: "tool", adjective: "автомобільний" }),
  "будівельний інструмент": g("будівельний інструмент", "tool", { family: "tool", adjective: "будівельний" }),
  "садовий інструмент": g("садовий інструмент", "tool", { family: "tool", adjective: "садовий" }),
  "свердла, диски та абразив": g("свердла, диски й абразив", "tool", { short: "свердла й диски" }),
  "компресори та шиноремонт": g("компресори та шиноремонт", "tool", { short: "компресори" }),
  "домкрати": g("домкрати", "tool"),
  "освіжувачі повітря": g("освіжувачі повітря", "accessory"),
  "автохімія та догляд": g("автохімія", "chemistry"),
  "зовнішні аксесуари": g("зовнішні аксесуари", "accessory"),
  "аксесуари для салону": g("аксесуари для салону", "accessory"),
  "чохли на кермо та сидіння": g("чохли на кермо й сидіння", "accessory", { short: "чохли" }),
  "гаджети та зарядні пристрої": g("гаджети та зарядні пристрої", "accessory", { short: "зарядні пристрої" }),
  "аварійний набір водія": g("аварійні набори водія", "accessory", { short: "аварійні набори" }),
  "номерні рамки": g("номерні рамки", "accessory"),
  "багажник і подорож": g("товари для багажника й подорожей", "accessory", { short: "товари для подорожей" }),
  "антени": g("антени", "accessory"),
  "ланцюги протиковзання": g("ланцюги протиковзання", "accessory"),
  "інші автотовари": g("інші автотовари", "accessory"),
  "автолампи": g("автолампи", "light"),
  "фари та ліхтарі": g("фари та ліхтарі", "light", { short: "фари" }),
  "задній ліхтар": g("задні ліхтарі", "light"),
  "основна фара (передня)": g("передні фари", "light"),
  "протитуманна фара(протитуманка)": g("протитуманні фари", "light"),
  "сигнал повороту": g("покажчики повороту", "light"),
  "повітряний фільтр(повітря)": g("повітряні фільтри", "parts", { family: "filter", adjective: "повітряні" }),
  "фільтр салону (салонний)": g("салонні фільтри", "parts", { family: "filter", adjective: "салонні" }),
  "фільтр палива (паливний)": g("паливні фільтри", "parts", { family: "filter", adjective: "паливні" }),
  "масляний фільтр": g("масляні фільтри", "parts", { family: "filter", adjective: "масляні" }),
  "фільтр масляний aкпп": g("фільтри АКПП", "parts", { family: "filter", adjective: "фільтри АКПП" }),
  "акумулятори": g("акумулятори"),
  "автоелектрика": g("автоелектрика"),
  "щітки склоочисника": g("щітки склоочисника", "wiper"),
  "важелі склоочисника": g("важелі склоочисника", "wiper"),
  "насос склоомивача": g("насоси склоомивача", "wiper"),
  "система зчеплення": g("деталі зчеплення"),
  "трос ручного гальма": cable("ручного гальма"),
  "стабілізатор": g("деталі стабілізатора"),
  "привідний вал": g("привідні вали та ШРУСи", "parts", { short: "привідні вали" }),
  "прокладки двигуна": g("прокладки двигуна"),
  "пружина амортизатора": g("пружини амортизатора", "parts", { short: "пружини" }),
  "гальмівні колодки": g("гальмівні колодки"),
  "гальмівні диски": g("гальмівні диски"),
  "гальмівні барабани": g("гальмівні барабани"),
  "гальмівний шланг": g("гальмівні шланги"),
  "гальмівний циліндр": g("гальмівні циліндри"),
  "гальмівний супорт": g("гальмівні супорти"),
  "сальники": g("сальники"),
  "сальник коробки передач": g("сальники КПП"),
  "сайлентблоки, втулки": g("сайлентблоки та втулки", "parts", { short: "сайлентблоки" }),
  "амортизатор підвіски": g("амортизатори підвіски", "parts", { short: "амортизатори" }),
  "ступиці/ підшипники": g("деталі маточин"),
  "опорні підшипники": bearing("опорні"),
  "підвісний підшипник": bearing("підвісні"),
  "підвіска двигуна і коробки передач(подушка)": g("подушки двигуна й КПП"),
  "патрубок охолодження(шланг)": g("патрубки охолодження"),
  "кульові опори": g("кульові опори"),
  "опора амортизатора(подушка)": g("опори амортизаторів"),
  "наконечник кермової тяги(рульовий)": g("рульові наконечники"),
  "кермова тяга(рульова)": g("рульові тяги"),
  "пильник кермової тяги(рульової)": g("пильники рульових тяг"),
  "пилозахисний комплект(пильники/відбійники)": g("пильники й відбійники амортизаторів", "parts", { short: "пильники й відбійники" }),
  "фланець": g("фланці"),
  "трос газу (акселератора)": cable("газу"),
  "троси спідометра": cable("спідометра"),
  "трос коробки передач(мкпп)": cable("КПП"),
  "датчик стоп сигналу": g("датчики стоп-сигналу"),
  "датчики": g("датчики"),
  "датчик abs": g("датчики ABS"),
  "насос охолоджуючої рідини(помпа)": g("помпи"),
  "ролики": g("ролики ременів"),
  "шківи": g("шківи"),
  "задня балка": g("деталі задньої балки"),
  "перемикач поворотів/склоочисника(гітара)": g("підрульові перемикачі"),
  "термостат": g("термостати"),
  "комплекти/ ремені грм": g("комплекти ГРМ"),
  "ремені клинові": g("поліклинові ремені"),
  "елементи закривання (замок/ручка)": g("замки й ручки дверей"),
  "бачки/ кришки": g("бачки та кришки"),
  "система запалення": g("деталі запалювання"),
  "ролики та направляючі розсувних дверей": g("ролики розсувних дверей"),
  "радіатори пічки": g("радіатори пічки"),
  "радіатор двигуна": g("радіатори двигуна"),
  "система змащення": g("деталі системи змащення"),
  "капот/трос капота та ручка": g("деталі капота"),
  "опори багажника(стійки)": g("газові упори багажника"),
  "проставка пружини(підкладка)": g("проставки пружин"),
  "гідро підсилювач керма(гпк)": g("деталі ГПК"),
  "прокладки піддону кпп": g("прокладки піддону КПП"),
  "болти головки блоку циліндрів": g("болти ГБЦ"),
  "склопідіймачі": g("склопідіймачі"),
  "маховики, вінець маховика": g("маховики"),
  "паливні насоси": g("паливні насоси"),
  "кнопка аварійки": g("кнопки аварійки"),
  "регулятор гальмівних сил": g("регулятори гальмівних сил"),
  "повітряна гофра": g("гофри повітряного фільтра", "parts", { short: "гофри фільтра" }),
  "трубка охолодження": g("трубки охолодження"),
  "заглушки двигуна": g("заглушки двигуна"),
  "вентилятор охолодження радіатора": g("вентилятори радіатора"),
  "масляний теплообмінник(радіатор)": g("масляні теплообмінники"),
  "дзеркала": g("дзеркала"),
  "двері": g("двері"),
  "турбокомпресор": g("турбокомпресори"),
  "електропривід ручного гальма (моторчик ручника)": g("моторчики ручника"),
  "реле поворотів": g("реле поворотів"),
  "генератор і стартер": g("генератори та стартери"),
  "компресор кондиціонера": g("компресори кондиціонера"),
  "бампер": g("бампери"),
  "клапан egr": g("клапани EGR"),
  "ремонтний комплект куліси": g("ремкомплекти куліси"),
  "трубки/ шланги": g("трубки та шланги"),
  "колісна арка (підкрильники/бризговики)": g("підкрилки та бризковики"),
};

const DOMAIN_NAME: Record<Domain, string> = {
  parts: "автозапчастини",
  tool: "інструмент",
  accessory: "автоаксесуари",
  chemistry: "автохімія",
  light: "освітлення",
  wiper: "склоочисники",
};

const key = (label: string) => label.replace(/\s+/g, " ").trim().toLocaleLowerCase("uk-UA");

// Only specialize a broad group when the supplier classified every item.
const subgroupNames = new Map<string, Map<string, GroupInfo>>([
  ["система зчеплення", new Map([
    ["трос зчеплення", cable("зчеплення")],
    ["комплект зчеплення", g("комплекти зчеплення")],
    ["вижимний підшипник", bearing("витискні")],
    ["циліндр зчеплення", g("циліндри зчеплення")],
  ])],
  ["ступиці/ підшипники", new Map([
    ["підшипник ступиці", bearing("колісні")],
    ["цапфа осі(ступиця)", g("маточини")],
  ])],
]);

function groupInfo(group: ManufacturerSeoGroup) {
  const variants = subgroupNames.get(key(group.label));
  if (variants && group.subgroups?.length === 1) {
    const [subgroup] = group.subgroups;
    const specific = variants.get(key(subgroup.label));
    if (specific && subgroup.productCount === group.productCount) return specific;
  }
  return describeManufacturerGroup(group.label);
}

// Unknown labels still read naturally: drop the "(Подушка)"-style catalogue
// hints and lower-case only the first word.
const fallbackInfo = (label: string): GroupInfo => {
  const clean = label.replace(/\s*\([^)]*\)\s*/gu, " ").replace(/\s*\/\s*/gu, " / ").replace(/\s+/g, " ").trim();
  const [first = "", second = ""] = Array.from(clean);
  const keepCase = second && second === second.toLocaleUpperCase("uk-UA") && second !== second.toLocaleLowerCase("uk-UA");
  return g(keepCase ? clean : first.toLocaleLowerCase("uk-UA") + clean.slice(first.length));
};

export const describeManufacturerGroup = (label: string) => GROUPS[key(label)] ?? fallbackInfo(label);

// "A, B і C"; "та" before a vowel ("чохли та автохімія"), but never a
// second "та" next to one already inside an item ("фари та ліхтарі").
const joinUk = (items: string[], last?: string) => {
  if (items.length <= 1) return items.join("");
  const tail = items.at(-1)!;
  const prev = items.at(-2)!;
  const hasTa = / та /u.test(tail) || / та /u.test(prev);
  const joiner = last ?? (/^[аеєиіїоуюя]/iu.test(tail) && !hasTa ? " та " : " і ");
  return `${items.slice(0, -1).join(", ")}${joiner === " та " && hasTa ? " і " : joiner}${tail}`;
};

type Direction = { phrase: string; short: string; count: number; domain: Domain; labels: string[] };

// Groups → directions: one entry per family, ranked by product count.
export const buildManufacturerDirections = (groups: ManufacturerSeoGroup[]): Direction[] => {
  const merged = new Map<string, { infos: { info: GroupInfo; count: number; label: string }[] }>();
  for (const group of groups) {
    if (!(group.productCount > 0) || !group.label.trim()) continue;
    const info = groupInfo(group);
    const id = info.family ?? `g:${info.phrase}`;
    const entry = merged.get(id) ?? { infos: [] };
    entry.infos.push({ info, count: group.productCount, label: group.label });
    merged.set(id, entry);
  }
  const directions: Direction[] = [];
  for (const [id, { infos }] of merged) {
    infos.sort((a, b) => b.count - a.count);
    const count = infos.reduce((sum, item) => sum + item.count, 0);
    const first = infos[0].info;
    let phrase = first.phrase;
    let short = first.phrase;
    const phrases = [...new Set(infos.map(({ info }) => info.phrase))];
    if (phrases.length > 1 && id === "cable") {
      const parts = phrases.map((value) => value.replace(/^троси /u, ""));
      phrase = `троси ${joinUk(parts.slice(0, 3), " та ")}`;
      short = `троси ${joinUk(parts.slice(0, 2), " та ")}`;
    } else if (phrases.length > 1 && id === "bearing") {
      const kinds = phrases.map((value) => value.replace(/ підшипники$/u, ""));
      phrase = `${joinUk(kinds, " та ")} підшипники`;
      short = "підшипники";
    } else if (phrases.length > 1 && id === "filter") {
      const adjectives = [...new Set(infos.map((item) => item.info.adjective!))].filter((a) => !a.includes("АКПП")).slice(0, 3);
      phrase = adjectives.length > 1 ? `${joinUk(adjectives, " та ")} фільтри` : "фільтри";
      short = "фільтри";
    } else if (phrases.length > 1 && id === "tool") {
      const adjectives = [...new Set(infos.map((item) => item.info.adjective!))].slice(0, 3);
      phrase = `${joinUk(adjectives)} інструмент`;
      short = `${joinUk(adjectives.slice(0, 2))} інструмент`;
    }
    if (phrases.length === 1 && first.short) short = first.short;
    directions.push({ phrase, short, count, domain: first.domain, labels: infos.map((item) => item.label) });
  }
  return directions.sort((a, b) => b.count - a.count);
};

// Combine only known, grammatically compatible phrases. Keep the group
// counts separate so combining words cannot change the selection advice.
const assortmentList = (values: string[]) => {
  const names = [...new Set(values)];
  const combine = (left: string, right: string, replacement: string) => {
    const a = names.indexOf(left);
    const b = names.indexOf(right);
    if (a === -1 || b === -1) return;
    names[Math.min(a, b)] = replacement;
    names.splice(Math.max(a, b), 1);
  };
  combine("зовнішні аксесуари", "аксесуари для салону", "аксесуари для кузова й салону");
  combine("заглушки двигуна", "подушки двигуна й КПП", "заглушки двигуна та опори силового агрегату");
  combine("кульові опори", "опори амортизаторів", "кульові шарніри й опори амортизаторів");
  combine("замки й ручки дверей", "ролики розсувних дверей", "замки, ручки й ролики дверей");
  combine("гальмівні циліндри", "циліндри зчеплення", "циліндри гальм та зчеплення");
  combine("важелі склоочисника", "щітки склоочисника", "важелі та щітки склоочисника");
  combine("пильники рульових тяг", "пильники й відбійники амортизаторів", "пильники рульових тяг і амортизаторів");

  const grouped = new Map<string, string[]>();
  for (const value of names) {
    const head = /^(гальмівні|датчики|радіатори|прокладки|сальники|деталі|рульові)(?: |$)/u.exec(value)?.[1];
    const subject = head ?? value;
    const terms = grouped.get(subject) ?? [];
    if (head && value !== head) terms.push(value.slice(head.length + 1));
    grouped.set(subject, terms);
  }
  return joinUk([...grouped].map(([subject, terms]) =>
    terms.length ? `${subject} ${joinUk(terms, " та ")}` : subject
  ));
};

const shareOf = (part: number, total: number) => (total > 0 ? part / total : 0);

// General assortment name from the domains that hold at least 10% of goods.
const generalName = (directions: Direction[], total: number) => {
  const byDomain = new Map<Domain, number>();
  for (const direction of directions) byDomain.set(direction.domain, (byDomain.get(direction.domain) ?? 0) + direction.count);
  const domains = [...byDomain.entries()].sort((a, b) => b[1] - a[1]);
  const major = domains.filter(([, count]) => shareOf(count, total) >= 0.1).slice(0, 3).map(([domain]) => DOMAIN_NAME[domain]);
  return {
    name: major.length ? joinUk(major) : DOMAIN_NAME[domains[0]?.[0] ?? "parts"],
    // The two largest domains only, for tight titles.
    pair: major.length > 2 ? joinUk(major.slice(0, 2)) : "",
    // A plain "автозапчастини" says nothing a parts brand's directions don't.
    // For parts brands the concrete directions say more than a general name.
    informative: !["parts", "wiper"].includes(domains[0]?.[0] ?? "parts"),
    primary: domains[0]?.[0] ?? ("parts" as Domain),
    domainCount: domains.length,
  };
};

const TITLE_BUDGET = SEO_TITLE_MAX_LENGTH - " | PartsON".length;
const fits = (value: string, budget = TITLE_BUDGET) => value.length <= budget;

const isNoBrand = (label: string) => /^no[ _-]*brand$/iu.test(label.trim());

// 1C keeps a few short brand codes in lower case ("vag"); brand acronyms are
// written in capitals everywhere else on the site.
export const manufacturerDisplayName = (label: string) => {
  const name = label.replace(/\s+/g, " ").trim();
  if (isNoBrand(name)) return "Товари без бренду";
  return /^[a-z]{2,4}$/u.test(name) ? name.toUpperCase() : name;
};

const formatCount = (count: number) => {
  const mod10 = count % 10;
  const mod100 = count % 100;
  const word = mod10 === 1 && mod100 !== 11 ? "товар" : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? "товари" : "товарів";
  return `${count.toLocaleString("uk-UA")} ${word}`;
};

export type ManufacturerSeo = {
  title: string;
  description: string;
  h1: string;
  intro: string;
  narrow: boolean;
};

export function buildManufacturerSeo(
  label: string,
  groups: ManufacturerSeoGroup[],
  productCount: number
): ManufacturerSeo {
  const name = manufacturerDisplayName(label);
  // Search spelling of the brand people actually type, only in the snippet.
  const descriptionName = /^kyb$/iu.test(label.trim()) ? "KYB (Каяба)" : name;
  const directions = buildManufacturerDirections(groups);
  const total = directions.reduce((sum, direction) => sum + direction.count, 0);
  const goodsCount = productCount > 0 ? productCount : total;

  if (!directions.length) {
    const title = [` — автозапчастини, ціни у Львові`, ` — автозапчастини`].map((tail) => name + tail).find((t) => fits(t)) ?? name;
    return {
      title,
      h1: `${name} — автозапчастини`,
      description: pickFittingSeoDescription([
        `${descriptionName} у PartsON: актуальні ціни й наявність, підбір за артикулом або VIN. Самовивіз у Львові або доставка по Україні.`,
        `${descriptionName} у PartsON: ціни й наявність. Доставка по Україні.`,
      ]),
      intro: `На цій сторінці зібрано товари ${name}, які є в каталозі PartsON. Шукайте позицію за назвою або артикулом.`,
      narrow: false,
    };
  }

  const general = generalName(directions, total);
  const [d1, d2, d3] = directions;
  const top1Share = shareOf(d1.count, total);
  const narrow = top1Share >= 0.6 || directions.length === 1;
  const isParts = general.primary === "parts" || general.primary === "wiper";

  // Title: concrete directions, richest that fits; later items compact.
  const pick = (list: Direction[], useShort = false) =>
    assortmentList(list.map((d, i) => (useShort || i > 0 ? d.short : d.phrase)));
  const d2Counts = d2 && shareOf(d2.count, total) >= 0.08;
  const titleCandidates: string[] = [];
  if (narrow) {
    if (d2Counts) titleCandidates.push(`${name} — ${pick([d1, d2])}`, `${name} — ${pick([d1, d2], true)}`);
    titleCandidates.push(`${name} — ${d1.phrase}, ціни у Львові`, `${name} — ${d1.phrase}`, `${name} — ${d1.short}`);
  } else {
    if (general.informative && d2) titleCandidates.push(`${name} — ${general.name}: ${pick([d1, d2], true)}`);
    if (d3) titleCandidates.push(`${name} — ${pick([d1, d2, d3])}`, `${name} — ${pick([d1, d2, d3], true)}`);
    if (general.informative && general.name.includes(",")) titleCandidates.push(`${name} — ${general.name}`);
    if (general.informative && general.pair) titleCandidates.push(`${name} — ${general.pair}`);
    if (d2) titleCandidates.push(`${name} — ${pick([d1, d2])}`, `${name} — ${pick([d1, d2], true)}`);
    titleCandidates.push(`${name} — ${general.name}`, `${name} — ${d1.short}`);
  }
  titleCandidates.push(`${name} — ${DOMAIN_NAME[general.primary]}`);
  const title = titleCandidates.find((t) => fits(t)) ?? name;

  // H1 explains what is sold; may run longer than the title, not endlessly.
  const H1_MAX = 72;
  const h1Candidates = narrow
    ? [`${name} — ${pick(d2Counts ? [d1, d2] : [d1])}`, `${name} — ${d1.phrase}`]
    : [
        ...(general.informative ? [`${name} — ${general.name}`] : []),
        `${name} — ${pick([d1, d2, d3].filter(Boolean) as Direction[])}`,
        `${name} — ${pick([d1, d2, d3].filter(Boolean) as Direction[], true)}`,
        `${name} — ${pick([d1, d2].filter(Boolean) as Direction[], true)}`,
      ];
  const h1 = h1Candidates.find((h) => h.length <= H1_MAX) ?? h1Candidates.at(-1)!;

  // Advice only when it matches the dominant direction and that direction
  // holds most of the assortment.
  const tip = top1Share >= 0.5 ? selectionTip(d1.phrase) : undefined;
  // A tip that already sends the buyer to VIN needs no second "підбір за VIN".
  const services = isParts && !tip?.includes("VIN")
    ? ["Підбір за артикулом або VIN, доставка по Україні.", "Доставка по Україні."]
    : ["Самовивіз у Львові або доставка по Україні.", "Доставка по Україні."];
  const countSentence = goodsCount >= 5 ? `У каталозі ${formatCount(goodsCount)}.` : "";
  const showDomain = !narrow && general.informative;
  const details = showDomain ? directions.filter((d) => !general.name.includes(d.phrase)) : directions;
  const listed = details.length ? details : directions;
  const prefix = showDomain && details.length ? `${general.name}: ` : "";
  const listOf = (items: Direction[], n: number) => assortmentList(items.slice(0, n).map((d) => d.phrase));
  const candidates: string[] = [];
  for (const withTip of tip ? [true, false] : [false]) {
    for (const n of [4, 3, 2]) {
      if (n > listed.length && n !== 2) continue;
      const summary = `${descriptionName} у PartsON — ${prefix}${listOf(listed, n)}.`;
      // Prefer a shorter list to repeating the same word in a selection tip.
      if (withTip && tip && summary.includes("двигуна") && tip.includes("двигуна")) continue;
      for (const withCount of countSentence ? [true, false] : [false]) {
        for (const service of services) {
          candidates.push([
            summary,
            withTip ? tip : "",
            withCount ? countSentence : "",
            service,
          ].filter(Boolean).join(" "));
        }
      }
    }
  }
  candidates.push(`${descriptionName} у PartsON — ${d1.phrase}. Доставка по Україні.`);
  const description = pickFittingSeoDescription(candidates);

  const introLead = `${name} у каталозі PartsON — ${listOf(directions, 3)}.`;
  const introHint = isParts
    ? "Сумісність з авто перевіряйте в картці товару або надішліть VIN менеджеру."
    : "Розміри, комплектацію та призначення дивіться в картці товару.";

  return { title, description, h1, intro: `${introLead} ${introHint}`, narrow };
}
