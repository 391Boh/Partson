// Admin "Зміна" API (app/api/admin/shift + app/lib/shift-server): admin-only,
// 1C lookup then site-search fallback, invoice preview keeps 1C problems,
// writing needs an idempotency key, lines are merged and bounded, cancel takes
// only a UUID, and an old 1C module answers 501; the admin's name goes into the
// 1C comment; receipts/write-offs, barcodes and the operations log; the PAX
// terminal queue (pairing, one payment at a time, the bridge route, an approved
// payment posts the invoice, nothing is ever resent). Offline: 1C is a stub.
import assert from 'node:assert/strict';
import * as nodeCrypto from 'node:crypto';
import * as nodeFs from 'node:fs';
import * as nodeFsPromises from 'node:fs/promises';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const dataDir = mkdtempSync(nodePath.join(os.tmpdir(), 'shift-terminal-'));
const load = (file, mocks, extra = {}) => {
  const exports = {};
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    exports, URL, Buffer, setTimeout, console: { ...console, info() {}, error: process.env.DEBUG ? console.error : () => {} },
    process: { env: { SHIFT_DATA_DIR: dataDir }, pid: 1, cwd: () => dataDir }, ...extra,
    require: (name) => { assert.ok(mocks[name], `unexpected import ${name}`); return mocks[name]; },
  });
  return exports;
};

let admin = { uid: 'u1', email: 'admin@example.test', name: 'Олена' };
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
const terminal = load('app/lib/shift-terminal.ts', {
  'server-only': {},
  'node:crypto': nodeCrypto,
  'node:fs': nodeFs,
  'node:fs/promises': nodeFsPromises,
  'node:path': { default: nodePath, ...nodePath },
  'app/lib/shift-server': shift,
});
const route = load('app/api/admin/shift/route.ts', {
  'next/server': { NextResponse: Response },
  'app/api/_lib/admin-auth': { verifyAdminRequest: async () => admin },
  'app/api/_lib/rateLimit': { checkRateLimit: () => ({ ok: true }) },
  'app/lib/shift-server': shift,
  'app/lib/shift-terminal': terminal,
});
const bridgeRoute = load('app/api/shift-bridge/route.ts', {
  'next/server': { NextResponse: Response },
  'app/api/_lib/rateLimit': { checkRateLimit: () => ({ ok: true }) },
  'app/lib/shift-server': shift,
  'app/lib/shift-terminal': terminal,
});

const get = (query) => route.GET({ nextUrl: new URL(`https://x.test/api/admin/shift?${query}`) });
const post = (body) => route.POST({ json: async () => body });

// Admin only.
admin = null;
assert.equal((await get('view=invoices')).status, 403);
assert.equal((await post({ op: 'preview', lines: [{ code: 'A', quantity: 1 }] })).status, 403);
assert.equal(calls.length, 0, 'No 1C call without an admin');
admin = { uid: 'u1', email: 'admin@example.test', name: 'Олена' };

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
assert.equal(calls.at(-1).body.Коментар, 'Олена · Іван', "The admin's name, not the email, goes to 1C");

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

// Receipt / write-off: posted at once, priced at the purchase price, the
// write-off needs a reason, the admin name leads the comment.
reply = (body) => ({ success: true, repeated: false, problems: [], invoice: { Вид: body.Вид, Ід: '6f1c2d3e-0000-4000-8000-0000000000a1', Номер: 'РТ-000009', Проведена: true, Сума: 15, Коментар: `PartsON Зміна k · ${body.Коментар}`, Рядки: [] } });
assert.equal((await post({ op: 'move', kind: 'out', key: 'abcdefgh-1', lines: [{ code: '00-2', quantity: 1 }] })).status, 400, 'Write-off needs a reason');
assert.equal((await post({ op: 'move', kind: 'in', lines: [{ code: '00-2', quantity: 1 }] })).status, 400, 'Needs a key');
payload = await (await post({ op: 'move', kind: 'out', key: 'abcdefgh-1', reason: 'Брак', comment: 'полиця 3', lines: [{ code: '00-2', quantity: 1 }] })).json();
assert.equal(payload.ok, true);
assert.equal(payload.invoice.kind, 'out');
assert.equal(payload.invoice.admin, 'Олена');
assert.equal(payload.invoice.note, 'полиця 3');
assert.equal(calls.at(-1).body.Дія, 'ЗмінаРух');
assert.equal(calls.at(-1).body.Вид, 'Списання');
assert.equal(calls.at(-1).body.Причина, 'Брак');
assert.equal(calls.at(-1).body.Рядки[0].Ціна, 20, 'No purchase price → regular price');

// Barcode attach.
reply = () => ({ success: true, existed: false });
payload = await (await post({ op: 'barcode', code: '00-2', barcode: '4006633130047' })).json();
assert.equal(payload.ok, true);
assert.deepEqual({ ...calls.at(-1).body }, { Дія: 'ЗмінаШтрихкод', Код: '00-2', Штрихкод: '4006633130047' });
assert.equal((await post({ op: 'barcode', code: '00-2', barcode: '12' })).status, 400);

// Operations log: kind and author parsed from the comment.
reply = () => ({ success: true, items: [
  { Вид: 'Продаж', Ід: 'a', Номер: '1', Коментар: 'PartsON Зміна 0f3c-1 · Олена · Іван · PAX RRN 601 код 123', Рядки: [] },
  { Вид: 'Прихід', Ід: 'b', Номер: '2', Коментар: 'PartsON Зміна 0f3c-2 · Петро', Рядки: [] },
  { Вид: 'Списання', Ід: 'c', Номер: '3', Коментар: 'PartsON Зміна 0f3c-3 · Причина: Брак', Рядки: [] },
] });
payload = await (await get('view=operations&days=1')).json();
assert.deepEqual(JSON.parse(JSON.stringify(payload.items.map((item) => [item.kind, item.admin, item.note]))), [
  ['sale', 'Олена', 'Іван · PAX RRN 601 код 123'],
  ['in', 'Петро', ''],
  ['out', '', 'Причина: Брак'],
]);

// ---- PAX terminal -----------------------------------------------------------
const INVOICE = '6f1c2d3e-0000-4000-8000-0000000000b1';
let invoicePosted = false;
let postFails = false;
reply = (body) => {
  if (body.Дія === 'ЗмінаНакладні') return { success: true, items: [{ Вид: 'Продаж', Ід: INVOICE, Номер: 'РТ-000500', Сума: 412, Проведена: invoicePosted, Скасована: false, Рядки: [] }] };
  if (body.Дія === 'ЗмінаПровести') {
    if (postFails) return { success: false, error_message: '1С не провела накладну', details: 'Превышен остаток' };
    invoicePosted = true;
    return { success: true, invoice: { Ід: INVOICE, Номер: 'РТ-000500', Сума: 412, Проведена: true, Коментар: 'x', Рядки: [] } };
  }
  return { success: true };
};
const bridge = (body, token) => bridgeRoute.POST({
  headers: { get: (name) => (name === 'authorization' && token ? `Bearer ${token}` : null) },
  json: async () => body,
  signal: { aborted: false },
});
const online = { connected: true, vendor: 'PAX', model: 'A930' };

let status = (await (await get('view=terminal')).json()).terminal;
assert.equal(status.paired, false);
response = await post({ op: 'pay', id: INVOICE });
assert.equal(response.status, 409, 'No bridge → no payment');
assert.match((await response.json()).error, /не підключено/);

const token = (await (await post({ op: 'pair-terminal' })).json()).token;
assert.ok(typeof token === 'string' && token.length >= 40);
assert.equal((await bridge({ op: 'poll', terminal: online, wait: false }, 'wrong-token-000000000000')).status, 401);
assert.equal((await bridge({ op: 'poll', terminal: online, wait: false })).status, 401, 'No token');
assert.ok(!readFileSync(nodePath.join(dataDir, 'terminal.json'), 'utf8').includes(token), 'Only a hash of the token is stored');

response = await post({ op: 'pay', id: INVOICE });
assert.equal(response.status, 409, 'Bridge never seen → offline');
payload = await (await bridge({ op: 'poll', terminal: online, wait: false }, token)).json();
assert.equal(payload.payment, undefined);
status = (await (await get('view=terminal')).json()).terminal;
assert.equal(status.online, true);
assert.equal(status.terminal.model, 'A930');

// Queue → the bridge takes it → approved → the invoice is posted with the RRN.
payload = await (await post({ op: 'pay', id: INVOICE })).json();
assert.equal(payload.ok, true);
const payment = payload.payment;
assert.equal(payment.amount, 412, 'The amount comes from 1C');
assert.match(payment.id, /^[0-9A-Z]{8,50}$/);
assert.equal((await (await post({ op: 'pay', id: INVOICE })).json()).payment.id, payment.id, 'Same invoice → the same payment');
payload = await (await bridge({ op: 'poll', terminal: online, wait: false }, token)).json();
assert.deepEqual({ ...payload.payment }, { id: payment.id, amount: '412.00', invoiceNumber: 'РТ-000500' });
payload = await (await bridge({ op: 'poll', terminal: online, wait: false }, token)).json();
assert.equal(payload.payment, undefined, 'Handed over once');
assert.equal((await (await bridge({ op: 'poll', terminal: online, activeId: payment.id }, token)).json()).cancel, false);
response = await post({ op: 'cancel', id: INVOICE });
assert.equal(response.status, 409, 'Cannot cancel an invoice being paid');
const beforeReport = calls.length;
await bridge({ op: 'result', id: payment.id, result: { approved: true, responseCode: '0000', rrn: '601234567890', approvalCode: '123456', cardMask: '4731XXXXXXXX9838', amount: '412.00' } }, token);
const posting = calls.slice(beforeReport).find((call) => call.body.Дія === 'ЗмінаПровести');
assert.ok(posting, 'Approved → 1C posts the invoice');
assert.equal(posting.body.Оплата, 'PAX RRN 601234567890 код 123456 картка *9838');
payload = await (await get(`view=payment&id=${payment.id}`)).json();
assert.equal(payload.payment.status, 'paid');
assert.equal(payload.payment.cardMask, '9838', 'Only the last 4 digits are kept');
response = await post({ op: 'pay', id: INVOICE });
assert.equal(response.status, 409, 'A posted invoice is not paid twice');

// A repeated or late result does not post again.
const beforeRepeat = calls.length;
await bridge({ op: 'result', id: payment.id, result: { approved: true, rrn: '1' } }, token);
assert.equal(calls.slice(beforeRepeat).filter((call) => call.body.Дія === 'ЗмінаПровести').length, 0);

// Declined → nothing posted; a new attempt for the same invoice is allowed.
const INVOICE_B = '6f1c2d3e-0000-4000-8000-0000000000b2';
let postedB = false;
reply = (body) => {
  if (body.Дія === 'ЗмінаНакладні') return { success: true, items: [{ Вид: 'Продаж', Ід: INVOICE_B, Номер: 'РТ-000501', Сума: 99.5, Проведена: postedB, Скасована: false, Рядки: [] }] };
  if (body.Дія === 'ЗмінаПровести') {
    if (postFails) return { success: false, error_message: '1С не провела накладну', details: 'Превышен остаток' };
    postedB = true;
    return { success: true, invoice: { Ід: INVOICE_B, Номер: 'РТ-000501', Сума: 99.5, Проведена: true, Рядки: [] } };
  }
  return { success: true };
};
let next = (await (await post({ op: 'pay', id: INVOICE_B })).json()).payment;
await bridge({ op: 'poll', terminal: online, wait: false }, token);
const beforeDecline = calls.length;
await bridge({ op: 'result', id: next.id, result: { approved: false, responseCode: '0005', message: 'ВІДХИЛЕНО' } }, token);
assert.equal(calls.slice(beforeDecline).filter((call) => call.body.Дія === "ЗмінаПровести").length, 0, 'Declined → not posted');
assert.equal((await (await get(`view=payment&id=${next.id}`)).json()).payment.status, 'declined');

// Cancel while on the terminal → the bridge is told to interrupt; its 1001 answer = cancelled.
next = (await (await post({ op: 'pay', id: INVOICE_B })).json()).payment;
assert.equal(next.status, 'queued', 'Retry after a decline is allowed');
await bridge({ op: 'poll', terminal: online, wait: false }, token);
await post({ op: 'pay-cancel', id: next.id });
assert.equal((await (await bridge({ op: 'poll', terminal: online, activeId: next.id }, token)).json()).cancel, true);
await bridge({ op: 'result', id: next.id, result: { approved: false, responseCode: '1001' } }, token);
assert.equal((await (await get(`view=payment&id=${next.id}`)).json()).payment.status, 'cancelled');

// Queued but cancelled before the bridge took it: never handed over.
next = (await (await post({ op: 'pay', id: INVOICE_B })).json()).payment;
await post({ op: 'pay-cancel', id: next.id });
assert.equal((await (await bridge({ op: 'poll', terminal: online, wait: false }, token)).json()).payment, undefined);

// Uncertain (connection lost, no receipt) → "unknown", no retry; «Оплачено» by hand settles it.
next = (await (await post({ op: 'pay', id: INVOICE_B })).json()).payment;
await bridge({ op: 'poll', terminal: online, wait: false }, token);
await bridge({ op: 'result', id: next.id, result: { approved: false, uncertain: true } }, token);
assert.equal((await (await get(`view=payment&id=${next.id}`)).json()).payment.status, 'unknown');
assert.equal((await (await bridge({ op: 'poll', terminal: online, wait: false }, token)).json()).payment, undefined, 'Never resent');

// Approved but 1C refuses to post → paid_unposted with a clear message.
postFails = true;
next = (await (await post({ op: 'pay', id: INVOICE_B })).json()).payment;
await bridge({ op: 'poll', terminal: online, wait: false }, token);
await bridge({ op: 'result', id: next.id, result: { approved: true, rrn: '7', approvalCode: '8', amount: '99.50' } }, token);
const unposted = (await (await get(`view=payment&id=${next.id}`)).json()).payment;
assert.equal(unposted.status, 'paid_unposted');
assert.match(unposted.message, /Оплату отримано, але 1С не провела/);
postFails = false;
assert.equal((await post({ op: 'pay', id: INVOICE_B })).status, 409, 'Paid → no second payment even if 1C did not post');

// The terminal is offline (bridge reports not connected) → no payment queued.
await bridge({ op: 'poll', terminal: { connected: false, error: 'PAX не відповідає' }, wait: false }, token);
response = await post({ op: 'pay', id: INVOICE });
assert.equal(response.status, 409);
assert.match((await response.json()).error, /PAX не відповідає/);

// Re-pairing invalidates the old token.
const token2 = (await (await post({ op: 'pair-terminal' })).json()).token;
assert.equal((await bridge({ op: 'poll', terminal: online, wait: false }, token)).status, 401);
assert.equal((await bridge({ op: 'poll', terminal: online, wait: false }, token2)).status, 200);
rmSync(dataDir, { recursive: true, force: true });

console.log('admin shift API: ok');
