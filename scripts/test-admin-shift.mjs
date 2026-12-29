// Admin "Зміна" API (app/api/admin/shift + app/lib/shift-server): admin-only,
// 1C lookup then site-search fallback, invoice preview keeps 1C problems,
// writing needs an idempotency key, lines are merged and bounded, cancel takes
// only a UUID, and an old 1C module answers 501. Offline: 1C is a stub.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const load = (file, mocks) => {
  const exports = {};
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    exports, URL, console: { ...console, info() {}, error() {} }, process: { env: {} },
    require: (name) => { assert.ok(mocks[name], `unexpected import ${name}`); return mocks[name]; },
  });
  return exports;
};

let admin = { uid: 'u1', email: 'admin@example.test' };
const calls = [];
let reply = () => ({ success: true });
let searchItems = [];
let euroRate = 50;
const euroPrices = { '00-00000079': 8.25, '00-2': 0.4, '00-1': 0.2 };
const euroPromo = { '00-2': 0.3 };

const shift = load('app/lib/shift-server.ts', {
  'server-only': {},
  'app/api/_lib/oneC': {
    oneCRequest: async (endpoint, options) => {
      calls.push({ endpoint, body: options.body });
      const body = reply(options.body);
      return { status: 200, text: JSON.stringify(body) };
    },
  },
  'app/lib/catalog-server': {
    searchCatalogIndex: async () => ({ items: searchItems, totalCount: searchItems.length }),
    fetchConfirmedEuroRate: async () => euroRate,
    fetchCatalogPriceDetailsByLookupKeys: async (keys) => ({
      prices: Object.fromEntries(keys.filter((key) => euroPrices[key]).map((key) => [key.toLowerCase(), euroPrices[key]])),
      costPrices: {},
      promoPrices: Object.fromEntries(keys.filter((key) => euroPromo[key]).map((key) => [key.toLowerCase(), euroPromo[key]])),
    }),
    toPriceUah: (priceEuro, rate) => (typeof priceEuro === 'number' && priceEuro > 0 ? Math.round(priceEuro * rate) : null),
  },
  'app/lib/public-product-price': { resolvePublicProductPriceEuro: (product) => product.priceEuro ?? null },
});
const route = load('app/api/admin/shift/route.ts', {
  'next/server': { NextResponse: Response },
  'app/api/_lib/admin-auth': { verifyAdminRequest: async () => admin },
  'app/api/_lib/rateLimit': { checkRateLimit: () => ({ ok: true }) },
  'app/lib/shift-server': shift,
});

const get = (query) => route.GET({ nextUrl: new URL(`https://x.test/api/admin/shift?${query}`) });
const post = (body) => route.POST({ json: async () => body });

// Admin only.
admin = null;
assert.equal((await get('view=invoices')).status, 403);
assert.equal((await post({ op: 'preview', lines: [{ code: 'A', quantity: 1 }] })).status, 403);
assert.equal(calls.length, 0, 'No 1C call without an admin');
admin = { uid: 'u1', email: 'admin@example.test' };

// Exact 1C match (barcode / code / article).
reply = (body) => body.Значення === '4006633130047'
  ? { success: true, items: [{ Код: '00-00000079', Назва: 'Фільтр масляний', Артикул: 'W712/75', Виробник: 'MANN', Залишок: 3 }] }
  : { success: true, items: [] };
let payload = await (await get('view=find&q=4006633130047')).json();
assert.equal(payload.source, '1c');
assert.deepEqual(JSON.parse(JSON.stringify(payload.items.map((item) => [item.code, item.price, item.promoPrice, item.stock]))), [['00-00000079', 413, null, 3]], 'Site UAH price: EUR × rate, rounded');
assert.equal(calls.at(-1).body.Дія, 'ЗмінаПошук');

// No exact match → site search candidates, described (price, stock) by 1C in search order.
searchItems = [{ code: '00-2' }, { code: '00-1' }, { code: '00-2' }];
reply = (body) => body.Коди
  ? { success: true, items: [{ Код: '00-1', Назва: 'B', Залишок: 0 }, { Код: '00-2', Назва: 'A', Залишок: 5 }] }
  : { success: true, items: [] };
payload = await (await get('view=find&q=oc 90')).json();
assert.equal(payload.source, 'search');
assert.deepEqual([...payload.items].map((item) => item.code), ['00-2', '00-1']);
assert.equal(payload.items[0].promoPrice, 15, 'Promo price shown when lower than the regular one');
assert.deepEqual([...calls.at(-1).body.Коди], ['00-2', '00-1'], 'Candidates are deduplicated');
assert.equal((await get('view=find&q=a')).status, 400, 'One character is not a search');

// Preview: lines merged, 1C problems returned instead of thrown, nothing written.
reply = (body) => ({
  success: false, written: false, problems: ['Немає ціни продажу в 1С: 00-1 B'],
  invoice: { Ід: '00000000-0000-0000-0000-000000000000', Номер: '', Сума: 40, Рядки: body.Рядки.map((line) => ({ Код: line.Код, Кількість: line.Кількість, Ціна: 20, Сума: 20 * line.Кількість })) },
});
let response = await post({ op: 'preview', lines: [{ code: '00-2', quantity: 1, price: 1 }, { code: '00-2', quantity: 1 }, { code: '00-1', quantity: 1 }] });
payload = await response.json();
assert.equal(payload.ok, false);
assert.deepEqual([...payload.problems], ['Немає ціни продажу в 1С: 00-1 B']);
assert.equal(calls.at(-1).body.Дія, 'ЗмінаНакладна');
assert.equal(calls.at(-1).body.Записати, false);
assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1).body.Рядки.map((line) => [line.Код, line.Кількість, line.Ціна]))), [['00-2', 2, 15], ['00-1', 1, 10]], 'Merged lines; server prices with promo, the phone price is ignored');
await post({ op: 'preview', promo: false, lines: [{ code: '00-2', quantity: 1 }] });
assert.equal(calls.at(-1).body.Рядки[0].Ціна, 20, 'Promo off → regular price');
assert.equal(calls.at(-1).body.Ключ, undefined, 'Preview carries no key');

// Bad lines never reach 1C.
const before = calls.length;
for (const lines of [[], [{ code: '', quantity: 1 }], [{ code: 'A', quantity: 0 }], [{ code: 'A', quantity: 1001 }], Array.from({ length: 101 }, (_, i) => ({ code: `C${i}`, quantity: 1 }))]) {
  assert.equal((await post({ op: 'preview', lines })).status, 400, JSON.stringify(lines).slice(0, 60));
}
assert.equal(calls.length, before);

// Write needs a key; the key and the admin go to 1C.
assert.equal((await post({ op: 'write', lines: [{ code: '00-2', quantity: 1 }] })).status, 400);
assert.equal((await post({ op: 'write', key: 'bad key%', lines: [{ code: '00-2', quantity: 1 }] })).status, 400);
reply = () => ({ success: true, written: true, problems: [], invoice: { Ід: '6f1c2d3e-0000-4000-8000-000000000001', Номер: 'РТ-000123', Сума: 20, Проведена: false, Рядки: [] } });
payload = await (await post({ op: 'write', key: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed', comment: ' Іван ', lines: [{ code: '00-2', quantity: 1 }] })).json();
assert.equal(payload.ok, true);
assert.equal(payload.written, true);
assert.equal(payload.invoice.number, 'РТ-000123');
assert.equal(payload.invoice.posted, false);
assert.equal(calls.at(-1).body.Записати, true);
assert.equal(calls.at(-1).body.Ключ, '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed');
assert.equal(calls.at(-1).body.Коментар, 'admin@example.test · Іван');

// «Оплачено» posts the invoice; only a UUID is accepted.
assert.equal((await post({ op: 'post', id: 'x' })).status, 400);
reply = () => ({ success: true, invoice: { Ід: '6f1c2d3e-0000-4000-8000-000000000001', Номер: 'РТ-000123', Проведена: true, Рядки: [] } });
payload = await (await post({ op: 'post', id: '6f1c2d3e-0000-4000-8000-000000000001' })).json();
assert.equal(payload.invoice.posted, true);
assert.equal(calls.at(-1).body.Дія, 'ЗмінаПровести');

// No confirmed euro rate → no invoice at a guessed price.
euroRate = null;
const beforeRate = calls.length;
response = await post({ op: 'preview', lines: [{ code: '00-2', quantity: 1 }] });
assert.equal(response.status, 503);
assert.match((await response.json()).error, /курсу/);
assert.equal(calls.length, beforeRate, '1C is not asked without a rate');
euroRate = 50;

// Cancel only takes an invoice UUID.
assert.equal((await post({ op: 'cancel', id: '1; drop' })).status, 400);
reply = () => ({ success: true, invoice: { Ід: '6f1c2d3e-0000-4000-8000-000000000001', Номер: 'РТ-000123', Скасована: true, Рядки: [] } });
payload = await (await post({ op: 'cancel', id: '6f1c2d3e-0000-4000-8000-000000000001' })).json();
assert.equal(payload.invoice.cancelled, true);
assert.equal(calls.at(-1).body.Дія, 'ЗмінаСкасувати');

// Settings: the invoice template 1C derives from recent sales.
reply = () => ({ success: true, settings: { Покупець: 'Роздрібний покупець', ПокупецьІснує: false, Склад: 'П2', Магазин: 'П2', Організація: 'ПП', Накладних: 120, Джерело: 'накладні', Готово: true } });
payload = await (await get('view=settings')).json();
assert.equal(payload.settings.ready, true);
assert.equal(payload.settings.invoices60d, 120);
assert.equal(payload.settings.customerExists, false);
assert.equal(calls.at(-1).body.Дія, 'ЗмінаНалаштування');

// 1C without the module → 501 with a clear message; other 1C errors → 422.
reply = () => ({ success: false, error_message: 'Невідома дія', details: 'ЗмінаНакладні' });
response = await get('view=invoices');
assert.equal(response.status, 501);
assert.match((await response.json()).error, /оновіть модуль/);
reply = () => ({ success: false, error_message: 'Накладну не знайдено' });
response = await post({ op: 'cancel', id: '6f1c2d3e-0000-4000-8000-000000000009' });
assert.equal(response.status, 422);
assert.match((await response.json()).error, /не знайдено/);

console.log('admin shift API: ok');
