// Product snippets: 1C model marks typed in Cyrillic ("А4", "6РК1705") read
// as Latin so they match searches, and the cars a product name itself names
// lead the description instead of whatever make sorts first.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const modules = new Map();
function load(file) {
  file = path.resolve(file);
  if (modules.has(file)) return modules.get(file);
  const exports = {};
  modules.set(file, exports);
  const source = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(source, { exports, URL, URLSearchParams, require: (name) => load((name.startsWith('app/') ? path.resolve(name) : path.resolve(path.dirname(file), name)) + '.ts') });
  return exports;
}

const { fixCatalogSpelling } = load('app/lib/catalog-label-format.ts');
const spelled = {
  'Ролик з натягувачем А4, А6 Fabia': 'Ролик з натягувачем A4, A6 Fabia',
  'Колодки MERCEDES С180 W203': 'Колодки MERCEDES C180 W203',
  'Ремінь 6РК1705': 'Ремінь 6PK1705',
  'Датчик АВS': 'Датчик ABS',
  'Комплект щеплення AКПП': 'Комплект зчеплення АКПП',
  'Масло 5W-30 4л': 'Масло 5W-30 4л',
  'Сайлентблок В 2шт': 'Сайлентблок В 2шт',
  'Шрус ВАЗ 2108': 'Шрус ВАЗ 2108',
  // Position abbreviations agree with the name's first word; a kit stays capitalised.
  'Трос гальма задн. прав. Vectra A (LIN320136/AD330270)': 'Трос гальма задній правий Vectra A (LIN320136/AD330270)',
  'Тяга рульова лів. /прав. Duster 10-': 'Тяга рульова ліва / права Duster 10-',
  'Гальмівні колодки задн Jumpy': 'Гальмівні колодки задні Jumpy',
  'кульова опора нижн. лів. /прав. W124/201': 'кульова опора нижня ліва / права W124/201',
  'К-т гальмівних колодок перед. LANOS 97-': 'Комплект гальмівних колодок передній LANOS 97-',
  'Р/к-т троса газу Laguna': 'Ремкомплект троса газу Laguna',
  'шланг гальмівний передн.MEGANE III': 'шланг гальмівний передній MEGANE III',
  'Ліхтар задній Прав T4 Білий': 'Ліхтар задній правий T4 Білий',
  'Холодильник термоел 15 л. VL-15': 'Холодильник термоел 15 л. VL-15',
  'Комплект MEYLE 0.5 л. W211/ W212': 'Комплект MEYLE 0.5 л. W211/ W212',
  'A1 I Рестайлинг': 'A1 I Рестайлінг',
  'C30 I рестайлинг 2': 'C30 I рестайлінг 2',
};
for (const [input, expected] of Object.entries(spelled)) assert.equal(fixCatalogSpelling(input), expected, input);

const { buildProductMetaDescription } = load('app/lib/product-seo-copy.ts');
const timingKit = buildProductMetaDescription({
  productName: 'Комплект ГРМ T5 TOURAN GOLF PASSAT 03-', producer: 'BOSCH', article: '1987945328',
  fitmentSource: 'AUDI A1 (8X1), A3 (8P1), A4 B8 (8K2); SEAT ALHAMBRA (710), ALTEA (5P1); VW GOLF V (1K1), PASSAT B6 (3C2), TOURAN (1T1), TRANSPORTER T5 (7HA)',
});
assert.match(timingKit, /для VW Golf V, Passat B6/, 'the named cars come first');
assert.ok(timingKit.indexOf('VW') < timingKit.indexOf('Audi') || !timingKit.includes('Audi'), 'a make the name does not mention follows');
assert.ok(timingKit.length <= 140);

const roller = buildProductMetaDescription({
  productName: 'Ролик з натягувачем А4, А6 Fabia 1.9-2.0TDI 99-', producer: 'INA', article: '534016410',
  fitmentSource: 'AUDI 100 C3 (443), A1 (8X1), A4 B5 (8D2), A6 C5 (4B2); SEAT ALHAMBRA (710); SKODA FABIA I (6Y2)',
});
assert.match(roller, /для Audi A4 B5, A6 C5/, 'Cyrillic А4/А6 in the name still pick Audi A4/A6');
assert.ok(roller.indexOf('Skoda Fabia') < roller.indexOf('Seat') || !roller.includes('Seat'), 'a named Skoda comes before an unnamed Seat');

const unnamed = buildProductMetaDescription({
  productName: 'Фільтр масляний', producer: 'MANN', article: 'W712',
  fitmentSource: 'AUDI A4 B5 (8D2); OPEL ASTRA G (T98); VW GOLF IV (1J1)',
});
assert.match(
  buildProductMetaDescription({ productName: 'Alloid Pro. Рівень будівельний 40см', producer: 'ALLOID', article: 'LD-007040', group: 'Будівельний інструмент', category: 'Інструмент' }),
  /^Купити Alloid Pro\./,
  'a Latin brand at the start keeps its capital'
);
assert.doesNotMatch(unnamed, /\(8D2\)|\(T98\)/, 'body codes stay out of the snippet');
assert.match(unnamed, /для Audi A4 B5; Opel Astra G; VW Golf IV/, 'no named car: 1C order, one model per make');

const cutFitment = buildProductMetaDescription({
  productName: 'Комплект ГРМ T5 TOURAN GOLF PASSAT 03-', producer: 'BOSCH', article: '1987945328',
  fitmentSource: 'AUDI A1, A3, A4 ALLROAD B8, A4 B8, A5; SEAT ALHAMBRA, ALTEA, ALTEA XL 1.2-2.5D 05.03-',
});
assert.match(cutFitment, /для T5 Touran Golf Passat \(з 2003\); Audi A1/, 'cars the cut 1C fitment misses still lead');
assert.ok(cutFitment.length <= 140);

const { buildProductSeoTitle, buildProductSeoHeading } = load('app/lib/product-seo-copy.ts');
const titles = [
  ['Комплект ГРМ T5 TOURAN GOLF PASSAT 03-', 'BOSCH', '1987945328', '', '1987945328 BOSCH — комплект ГРМ T5 Touran Golf Passat'],
  ['Фільтр повітря KIA RIO HYUNDAI ACCENT 02-', 'ALPHA', 'AF1741', 'KIA RIO II (JB); HYUNDAI ACCENT II (LC)', 'AF1741 ALPHA — фільтр повітря KIA Rio II, Hyundai Accent II'],
  ['Прокладка теплообмінника VAG 88-', 'ELRING', 'EL634380', '', 'EL634380 ELRING — прокладка теплообмінника VAG (з 1988)'],
  ['Фільтр паливний', 'BOSCH', '1457429656', 'VW GOLF V (1K1)', '1457429656 BOSCH — фільтр паливний VW Golf V'],
  ['Фільтр паливний MASTER TRAFIC 10-', 'BOSCH', 'F026402378', '', 'F026402378 BOSCH — фільтр паливний Master Trafic (з 2010)'],
  ['Фільтр масляний', 'MANN', 'W712', '', 'W712 MANN — фільтр масляний | PartsON'],
];
for (const [name, producer, article, fitmentSource, expected] of titles) {
  const input = {name, producer, article, fitmentSource};
  const title = buildProductSeoTitle(input);
  assert.equal(title, expected);
  assert.ok(title.length <= 60 && !title.includes('…'), title);
  const {main, detail} = buildProductSeoHeading(input);
  const heading = [main, detail].filter(Boolean).join(' ');
  assert.ok(!heading.includes(article) && !heading.includes(producer), heading);
  assert.ok(title.includes(article) && title.includes(producer), title);
  assert.doesNotMatch(heading, /(?:^|\s)\d{2}-(?:\s|$)/);
  if (article === 'AF1741') assert.equal(heading, 'Фільтр повітря для KIA Rio II, Hyundai Accent II');
  if (article === 'EL634380') assert.equal(heading, 'Прокладка теплообмінника для VAG (з 1988)');
  const desc = buildProductMetaDescription({...input, productName:name});
  assert.ok(desc.length <= 140);
  if (article === '1457429656') assert.match(desc, /1 457 429 656/);
  if (article === '1987945328') assert.match(desc, /1 987 945 328/);
}
assert.match(buildProductSeoHeading({name:'Олива 5W-30 4л'}).main, /5W-30 4л/);

// The display name and fitment stand alone above the maker and article fields.
for (const [name, producer, article, expected] of [
  ['ALPHA AF1912 Фільтр повітряний', 'ALPHA', 'AF1912', 'Фільтр повітряний'],
  ['Фільтр оливи — FEBI BILSTEIN 01234', 'Febi Bilstein', '01234', 'Фільтр оливи'],
  ['Амортизатор KYB335808', 'KYB', 'KYB335808', 'Амортизатор'],
  ['Кільце AX1234 15 мм', 'AX', '1234', 'Кільце AX1234 15 мм'],
  ['Клапан для Ford Focus', 'Ford', '', 'Клапан для Ford Focus'],
  ['Фільтр A+B.7', '', 'A+B.7', 'Фільтр'],
  ['Олива 5W-30 4л', '', '30', 'Олива 5W-30 4л'],
  ['Фільтр оливи', 'MANN', 'W712', 'Фільтр оливи'],
]) {
  const heading = buildProductSeoHeading({name, producer, article});
  assert.equal(heading.main, expected);
  assert.equal(heading.displayName, expected);
  assert.equal(heading.detail, '');
}

console.log('Product SEO copy passed: Latin model marks, named cars first, article-led titles.');

const { buildPageMetadata } = load('app/lib/seo-metadata.ts');
const meta = buildPageMetadata({
  title: 'Фільтри — Фільтри | PartsON | PartsON',
  description: 'Фільтри. Звірте розміри. Звірте розміри.',
  canonicalPath: '/groups/filtry',
});
assert.equal(meta.title.absolute, 'Фільтри | PartsON');
assert.equal(meta.description, 'Звірте розміри.');
assert.equal(meta.openGraph.description, meta.description);
assert.equal(meta.twitter.title, meta.title.absolute);
const hose = buildProductMetaDescription({
  productName: 'IMP220173 Шланг гумовий системи охолодження AUDI 80 72-',
  producer: 'PartsON', article: 'IMP220173', subGroup: 'Патрубок охолодження (Шланг)',
});
assert.doesNotMatch(hose, /для еми|PartsON.*PartsON/);
assert.match(hose, /IMP220173/);
const longCode = 'AB123456789012345678901234567';
const complete = buildProductSeoTitle({ name: 'Фільтр оливи автомобільний для легкового автомобіля', producer: 'NO BRAND', article: longCode });
assert.ok(complete.includes(longCode) && complete.length <= 60 && !complete.includes('…'), complete);
assert.doesNotMatch(complete, /NO BRAND/);

// Product snippets open with the buying intent, the part and both ways to get it.
{
  const { accusativeProductPhrase } = load('app/lib/product-seo-copy.ts');
  const spark = buildProductMetaDescription({ productName: 'Свічка запалювання', producer: 'BOSCH', article: '0242235666', group: 'Свічки запалювання', category: 'Система запалювання' });
  assert.match(spark, /^Купити свічку запалювання BOSCH 0 242 235 666 у Львові або з доставкою по Україні\./, spark);
  assert.ok(spark.length <= 140);
  const accessory = buildProductMetaDescription({ productName: 'Освіжувач повітря AREON Fresh Wave Ocean', producer: 'AREON', article: 'FW06', category: 'Інше', group: 'Освіжувачі повітря' });
  assert.match(accessory, /^Купити освіжувач повітря .* у Львові або з доставкою по Україні\./, accessory);
  for (const [phrase, expected] of [
    ['Гальмівна колодка', 'Гальмівну колодку'], ['Ліва передня фара', 'Ліву передню фару'], ['Олива моторна 5W-30', 'Оливу моторну 5W-30'],
    ['Опора двигуна', 'Опору двигуна'], ['Свічка запалювання', 'Свічку запалювання'], ['Фільтр масляний', 'Фільтр масляний'],
    ['Колодки гальмівні', 'Колодки гальмівні'], ['ШРУС зовнішній', 'ШРУС зовнішній'],
  ]) assert.equal(accusativeProductPhrase(phrase), expected);
  console.log('Product meta description passed: "Купити … у Львові або з доставкою по Україні" with the accusative part name.');
}

// Titles within 60 characters, cut at a clause or word, never with "…";
// a maker the name already gives (in Cyrillic, by its first word or at the
// end of the article) is not repeated, nor is a model in the fitment list.
{
  const { fitSeoTitle, buildPageMetadata: page } = load('app/lib/seo-metadata.ts');
  assert.equal(fitSeoTitle('ТО Volkswagen Golf IV і Skoda Octavia: що міняти і які запчастини підходять'), 'ТО Volkswagen Golf IV і Skoda Octavia: що міняти');
  assert.equal(fitSeoTitle('Фільтри на ТО: масляний, повітряний, салонний, паливний — коли міняти'), 'Фільтри на ТО: масляний, повітряний, салонний, паливний');
  assert.equal(fitSeoTitle('Коли міняти ремінь ГРМ: через скільки км, ознаки зносу і комплект'), 'Коли міняти ремінь ГРМ: через скільки км, ознаки зносу');
  assert.equal(fitSeoTitle('Авторинок на Перфецького, 8 у Львові — графік магазину PartsON'), 'Авторинок на Перфецького, 8 у Львові — графік магазину');
  assert.equal(fitSeoTitle('Коротка назва'), 'Коротка назва');
  assert.equal(page({ title: 'ТО Volkswagen Golf IV і Skoda Octavia: що міняти і які запчастини підходять', description: 'x', canonicalPath: '/blog/x' }).title.absolute,
    'ТО Volkswagen Golf IV і Skoda Octavia: що міняти');
  const { buildProductSeoTitle: title, buildProductMetaDescription: describe } = load('app/lib/product-seo-copy.ts');
  assert.equal(title({ name: 'Освіжувач повітря АРЕОН СПОРТ ЛЮКС Платіна', producer: 'AREON', article: 'SL03' }), 'SL03 — освіжувач повітря АРЕОН СПОРТ ЛЮКС Платіна | PartsON');
  const alloid = title({ name: 'Круг відрізний по металу Alloid 41 14A 125*1.0*22.2', producer: 'ALLOID BUILDING TOOLS', article: 'W12510-M' });
  assert.doesNotMatch(alloid, /BUILDING TOOLS/);
  assert.ok(alloid.length <= 60 && !alloid.includes('…'), alloid);
  // A car in the title outweighs the maker (still in the description).
  assert.equal(title({ name: 'Амортизатор передній масляний', producer: 'MAGNUM', article: 'AHW004MT', fitmentSource: 'SEAT IBIZA II (6K1)' }),
    'AHW004MT — амортизатор передній масляний Seat Ibiza II');
  const long = title({ name: 'Втулка стабілізатора передня внутрішн VW Sharan 95-', producer: 'FORTUNE', article: 'FZ90422' });
  assert.ok(long.length <= 60 && !long.includes('…'), long);
  assert.match(describe({ productName: 'Фільтр салону RANGE ROVER', producer: 'jpn', article: '40F2013JPN' }), /^Купити фільтр салону 40F2013JPN /);
  const fit = describe({ productName: 'Фільтр повітряний', producer: 'ALPHA', article: 'AF1778', fitmentSource: 'BMW 5 (E34), 5 Touring (E34), Alpina B10 (E34), Alpina B10' });
  assert.equal((fit.match(/Alpina B10/g) || []).length, 1, fit);
  console.log('Title fitting passed: 60 characters at a clause or word, no "…", no repeated maker or model.');
}

// The article and genuine series name survive even when supplier data repeats a brand.
{
  const { buildProductImageAlt } = load("app/lib/product-seo-copy.ts");
  const { normalizeProductDisplayName } = load("app/lib/product-display-name.ts");
  const { formatCarModelName } = load("app/lib/catalog-label-format.ts");
  assert.equal(normalizeProductDisplayName("Трос ручн. гальма Caddy"), "Трос ручного гальма Caddy");
  assert.equal(formatCarModelName("A4 allroad IV B8 Рестайли"), "A4 allroad IV B8 Рестайлінг");
  for (const [brand, producer] of [["Alloid", "ALLOID BUILDING TOOLS"], ["TJG", "TJG AUTO TOOLS"]]) {
    const productName = "Затискач для кузовних робіт " + brand;
    const input = { productName, producer, article: "D4-101", category: "Інше", group: "Ручний інструмент" };
    for (const text of [buildProductMetaDescription(input), buildProductImageAlt(input)]) {
      assert.equal(text.match(new RegExp(brand, "ig"))?.length, 1, text);
      assert.ok(text.includes("D4-101"), text);
    }
  }
  assert.equal(buildProductImageAlt({ productName: "Ароматизатор POM POM", producer: "NO BRAND", article: "A-1" }),
    "Ароматизатор POM POM — A-1");
  assert.doesNotMatch(buildProductSeoTitle({ name: "Трос спідометра Passat 08.82-", article: "AD55" }), /08\.82-/);
}
