import assert from 'node:assert/strict';
import { buildCatalogCsv, diffImportRow, parseCsv, readImportRows } from '../app/lib/catalog-csv.ts';
import { describeEditConflicts, findEditConflicts, readAdminEditState } from '../app/lib/admin-edit-conflicts.ts';

// Export: Excel-ready (BOM, ";", decimal comma), purchase price only on request,
// quotes and formula-looking text neutralised.
const products = [
  { code: '00-1', article: 'W712/95', name: 'Фільтр; масляний "MANN"', producer: 'MANN', group: 'Фільтри', priceEuro: 7.2, costPriceEuro: 5.5, promoPriceEuro: null, quantity: 3 },
  { code: '00-2', article: '=1+1', name: 'Без ціни', producer: '', priceEuro: null, quantity: 0 },
];
const publicCsv = buildCatalogCsv(products, { includeCostPrice: false });
assert.ok(publicCsv.startsWith('﻿Код;Артикул;Назва;Виробник;Група;Підгрупа;Категорія;Ціна продажу, €;Акція, €;Залишок\r\n'));
assert.ok(!publicCsv.includes('Закупівля'), 'No purchase price column without the option');
assert.ok(!publicCsv.includes('5,50'), 'No purchase price value without the option');
assert.ok(publicCsv.includes('"Фільтр; масляний ""MANN"""'));
assert.ok(publicCsv.includes("'=1+1"), 'A formula-looking cell is neutralised');
assert.ok(publicCsv.includes(';7,20;;3\r\n'));
const costCsv = buildCatalogCsv(products, { includeCostPrice: true });
assert.ok(costCsv.includes('Закупівля, €') && costCsv.includes(';7,20;5,50;;3\r\n'));

// Round trip: the exported file imports back with the same values.
const back = readImportRows(parseCsv(costCsv));
assert.deepEqual(back.errors, []);
assert.deepEqual(back.fields, ['name', 'producer', 'priceEuro', 'costPriceEuro', 'quantity']);
assert.deepEqual(back.rows[0], { line: 2, code: '00-1', name: 'Фільтр; масляний "MANN"', producer: 'MANN', priceEuro: 7.2, costPriceEuro: 5.5, quantity: 3 });
assert.equal(back.rows[1].producer, undefined, 'An empty cell leaves the field as is');
assert.equal(back.rows[1].priceEuro, undefined);
assert.equal(back.rows[1].quantity, 0);

// Hand-made files: comma or tab delimiter, aliases, decimal point, errors per line.
const handmade = readImportRows(parseCsv('code,Цена,Остаток\n00-1,"12.5",4\n00-2,abc,1\n00-1,3,1\n,1,1\n00-3,1.234,2\n00-4,1,2.5\n'));
assert.deepEqual(handmade.fields, ['priceEuro', 'quantity']);
assert.deepEqual(handmade.rows, [{ line: 2, code: '00-1', priceEuro: 12.5, quantity: 4 }]);
assert.deepEqual(handmade.errors.map((error) => error.line), [3, 4, 5, 6, 7]);
assert.match(handmade.errors[1].message, /уже був у рядку 2/);
assert.equal(readImportRows(parseCsv('Код\tЗалишок\n00-9\t7\n')).rows[0].quantity, 7);
assert.match(readImportRows(parseCsv('Назва;Ціна\nx;1\n')).errors[0].message, /Немає колонки «Код»/);
assert.match(readImportRows(parseCsv('Код;Група\n1;x\n')).errors[0].message, /Немає жодної колонки/);

// Preview diff: only real changes, cents and zero-vs-empty are not changes.
const current = { code: '00-1', name: 'Фільтр', producer: 'MANN', priceEuro: 7.2, costPriceEuro: null, quantity: 3 };
assert.deepEqual(diffImportRow({ line: 2, code: '00-1', name: 'Фільтр ', priceEuro: 7.2, costPriceEuro: 0, quantity: 5 }, current),
  [{ field: 'quantity', from: 3, to: 5 }]);
assert.deepEqual(diffImportRow({ line: 2, code: '00-1', priceEuro: 6.99 }, current), [{ field: 'priceEuro', from: 7.2, to: 6.99 }]);
console.log('Catalog CSV passed: Excel export, cost column only on request, formula guard, round trip, aliases, per-line errors, diff.');

// Concurrent-edit comparison used by product-update.
assert.equal(readAdminEditState({ name: 1, priceEuro: -1, quantity: 2, extra: 'x' })?.quantity, 2);
assert.equal(readAdminEditState({ name: 1, priceEuro: -1 }), null);
const conflicts = findEditConflicts({ name: 'A', priceEuro: 0, quantity: 3 }, { name: ' a ', priceEuro: null, quantity: 1 });
assert.deepEqual(conflicts.map((item) => item.field), ['quantity']);
assert.match(describeEditConflicts(conflicts), /залишок: було 3, зараз 1/);
console.log('Edit conflicts passed: sanitised input, case/space and zero tolerance, readable message.');
