// Manufacturer page SEO is built from the brand's real assortment: titles
// name what the brand sells, advice only follows the dominant direction,
// and nothing is cut, padded with "та ще N груп" or repeated.
import assert from "node:assert/strict";
import { buildManufacturerSeo } from "../app/lib/manufacturer-seo.ts";

const seo = (label, groups, count) =>
  buildManufacturerSeo(label, groups.map(([l, n]) => ({ label: l, productCount: n })), count);

const vitol = seo("VITOL", [["Освіжувачі повітря", 125], ["Чохли на кермо та сидіння", 124], ["Автохімія та догляд", 113], ["Номерні рамки", 90], ["Аварійний набір водія", 48], ["Домкрати", 39], ["Щітки склоочисника", 43]], 774);
const bosch = seo("BOSCH", [["Щітки склоочисника", 94], ["Акумулятори", 74], ["Масляний фільтр", 26], ["Фільтр палива (Паливний)", 23], ["Автолампи", 18], ["Комплекти/ Ремені ГРМ", 13]], 279);
const kyb = seo("KYB", [["Амортизатор підвіски", 34], ["Пружина амортизатора", 5], ["Кульові опори", 1]], 41);
const hans = seo("HANS", [["Ручний інструмент", 270], ["Автохімія та догляд", 2]], 272);
const noBrand = seo("NO BRAND", [["Аксесуари для салону", 76], ["Аварійний набір водія", 45], ["Ручний інструмент", 23], ["Фари та ліхтарі", 37], ["Освіжувачі повітря", 37]], 427);
const tiny = seo("vag", [["Капот/Трос капота та ручка", 1]], 1);
const empty = seo("SOMEBRAND", [], 0);
const all = [vitol, bosch, kyb, hans, noBrand, tiny, empty];

// One 1C clutch group contains several different types of parts.
const clutch = (productCount, subgroups) => ({
  label: "Система зчеплення", productCount,
  subgroups: subgroups.map(([label, count]) => ({ label, productCount: count })),
});
for (const [name, handbrake, cables] of [["CAVO", 62, 16], ["Adriauto", 82, 78]]) {
  const result = buildManufacturerSeo(name, [
    { label: "Трос ручного гальма", productCount: handbrake },
    clutch(cables, [["Трос зчеплення", cables]]),
  ], handbrake + cables);
  all.push(result);
  for (const field of ["title", "h1", "description", "intro"]) {
    assert.match(result[field], /троси ручного гальма та зчеплення/u);
    assert.doesNotMatch(result[field], /комплекти зчеплення|троси.*троси/iu);
  }
}
for (const [subgroups, expected] of [
  [[], "деталі зчеплення"],
  [[["Трос зчеплення", 2]], "деталі зчеплення"],
  [[["Трос зчеплення", 2], ["Комплект зчеплення", 1]], "деталі зчеплення"],
  [[["Комплект зчеплення", 3]], "комплекти зчеплення"],
  [[["Циліндр зчеплення", 3]], "циліндри зчеплення"],
  [[["Вижимний підшипник", 3]], "витискні підшипники"],
]) {
  const result = buildManufacturerSeo("TEST", [clutch(3, subgroups)], 3);
  assert.ok(result.title.includes(expected), result.title);
  assert.ok(result.description.includes(expected), result.description);
}
const snr = buildManufacturerSeo("SNR", [
  { label: "Опорні підшипники", productCount: 8 },
  { label: "Ступиці/ Підшипники", productCount: 7, subgroups: [{ label: "Підшипник ступиці", productCount: 7 }] },
], 15);
assert.match(snr.title, /опорні та колісні підшипники/u);
const brakes = seo("ABE", [["Гальмівний шланг", 11], ["Гальмівні колодки", 10], ["Гальмівні диски", 8]], 29);
assert.match(brakes.title, /гальмівні шланги, колодки та диски/u);
const sensors = seo("EPS", [["Датчик стоп сигналу", 5], ["Датчики", 4]], 9);
assert.doesNotMatch(sensors.title, /датчики.*датчики/iu);
all.push(snr, brakes, sensors);

// The old VITOL page promised aroma advice and narrowed the brand to fresheners.
assert.doesNotMatch(vitol.description, /аромат/u);
assert.match(vitol.h1, /автоаксесуари/u);
// BOSCH sells wipers, batteries and filters: no wiper-length advice.
assert.doesNotMatch(bosch.description, /довжину щітки/u);
assert.match(bosch.title, /акумулятори/u);
// A narrow brand names its goods and gets advice that fits them.
assert.match(kyb.title, /^KYB — амортизатори/u);
assert.match(kyb.description, /^KYB \(Каяба\) у PartsON/u);
assert.match(kyb.description, /вісь/u);
assert.equal((kyb.description.match(/VIN/gu) || []).length, 1, "VIN named once");
// Tools: tool wording, no VIN.
assert.match(hans.description, /робочий розмір/u);
assert.doesNotMatch(hans.description, /VIN/u);
// NO BRAND is not a manufacturer.
for (const field of ["title", "description", "h1", "intro"]) assert.doesNotMatch(noBrand[field], /NO BRAND/u);
assert.match(noBrand.title, /^Товари без бренду — /u);
// Brand codes kept in lower case by 1C read as acronyms.
assert.match(tiny.title, /^VAG — /u);
assert.doesNotMatch(tiny.description, /У каталозі 1 /u, "no count for a 1-product brand");

for (const s of all) {
  assert.ok(s.title.length + " | PartsON".length <= 60, `title fits: ${s.title}`);
  assert.ok(s.description.length <= 160 && s.description.length >= 60, `description length: ${s.description}`);
  assert.doesNotMatch(s.description, /…$|та ще \d/u);
  assert.equal((s.description.match(/PartsON/gu) || []).length, 1, `PartsON once: ${s.description}`);
  assert.doesNotMatch(s.title, /PartsON/u);
}
console.log("manufacturer seo: ok");
