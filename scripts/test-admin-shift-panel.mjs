// Admin "Зміна" panel UI, offline (bundled with esbuild, the API is a stub, the
// camera is never opened). Non-admins see the gate. An admin sees their name
// and the PAX state, pairs the shop PC bridge (token shown once), sells: finds a
// product, sees the 1C total, creates an invoice, sends the sum to the PAX and
// follows it to «paid». A second invoice is cancelled from the log. Прихід
// takes a hardware-scanner burst, Списання needs a reason, and an unknown
// barcode is attached to a product. Missing prices block the invoice; touch
// targets are ≥44px and nothing scrolls sideways on the phone.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const { chromium } = await import(process.argv[2] || 'playwright');
const shotDir = process.argv[3] || '';

const harness = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import ShiftPanel from './app/admin/zmina/ShiftPanel';
createRoot(document.getElementById('root')).render(<ShiftPanel />);`;
const result = await build({
  stdin: { contents: harness, resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true, write: false, platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /(^|\/)get-admin-token$/ }, (args) => ({ path: args.path, namespace: 'mock' }));
    b.onResolve({ filter: /^next\/link$/ }, (args) => ({ path: args.path, namespace: 'mock-link' }));
    b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const getAdminIdToken = async () => "offline-token";' }));
    b.onLoad({ filter: /.*/, namespace: 'mock-link' }, () => ({ contents: 'import React from "react"; export default function Link({ href, ...props }) { return React.createElement("a", { href, ...props }); }', loader: 'jsx', resolveDir: process.cwd() }));
  } }],
});
const bundle = result.outputFiles[0].text;
const css = readFileSync('public/styles/dev.css');

const products = {
  OC90: { Код: '00-00000079', Назва: 'Фільтр масляний KNECHT OC 90', Артикул: 'OC90', Виробник: 'KNECHT', Ціна: 389, Акція: 350, Залишок: 4 },
  NOPRICE: { Код: '00-00000555', Назва: 'Свічка запалювання NGK BKR6E', Артикул: 'BKR6E', Виробник: 'NGK', Ціна: 0, Акція: null, Залишок: 10 },
};
const barcodes = { '4009026000012': products.OC90 };
const byCode = Object.fromEntries(Object.values(products).map((item) => [item.Код, item]));

let state;
const reset = () => {
  state = {
    operations: [], writes: [], moves: [], attached: [], pays: [], posts: [], refunds: [], fiscal: [], prroSaves: [], paired: false, payment: null, paymentPolls: 0,
    prro: { enabled: false, ready: false, baseUrl: 'https://api.checkbox.ua', licenseKey: '', login: '', hasPassword: false, hasPin: false, printOnPax: true, updatedBy: '', updatedAt: null },
    prroShift: null,
  };
};
reset();

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://x');
  if (url.pathname === '/bundle.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(bundle); return; }
  if (url.pathname === '/style.css') { response.setHeader('Content-Type', 'text/css'); response.end(css); return; }
  if (url.pathname === '/api/admin/shift') {
    assert.equal(request.headers.authorization, 'Bearer offline-token');
    let raw = ''; for await (const chunk of request) raw += chunk;
    response.setHeader('Content-Type', 'application/json');
    await new Promise((r) => setTimeout(r, 60));
    const send = (status, body) => { response.statusCode = status; response.end(JSON.stringify(body)); };
    const product = (item) => ({ code: item.Код, name: item.Назва, article: item.Артикул, producer: item.Виробник, price: item.Ціна, promoPrice: item.Акція, stock: item.Залишок });
    const terminal = () => ({
      paired: state.paired, online: state.paired, lastSeenAt: state.paired ? Date.now() : null, pairedBy: state.paired ? 'Олена' : '',
      terminal: state.paired ? { connected: true, vendor: 'PAX', model: 'A930', address: 'COM5 (USB)', connection: 'usb', version: '1.2' } : null,
      active: state.payment && ['queued', 'sent'].includes(state.payment.status) ? state.payment : null,
    });
    if (request.method === 'GET') {
      const view = url.searchParams.get('view');
      if (view === 'operations') return send(200, { ok: true, items: state.operations, fiscal: state.fiscal });
      if (view === 'prro') return send(200, { ok: true, settings: state.prro, shift: state.prroShift, shiftError: '' });
      if (view === 'returnable') {
        const sale = state.operations.find((item) => item.id === url.searchParams.get('id'));
        const returned = state.operations.filter((item) => item.kind === 'return' && item.baseId === sale.id);
        const lines = sale.lines
          .map((line) => ({ ...line, quantity: line.quantity - returned.flatMap((item) => item.lines).filter((item) => item.code === line.code).reduce((sum, item) => sum + item.quantity, 0) }))
          .filter((line) => line.quantity > 0)
          .map((line) => ({ ...line, sum: line.price * line.quantity }));
        return send(200, { ok: true, sale, lines, returned, card: /RRN/.test(sale.note), bridgeReady: true });
      }
      if (view === 'settings') return send(200, { ok: true, admin: 'Олена', settings: { customer: 'Роздрібний покупець', customerExists: true, warehouse: 'П2', shop: 'П2', organization: 'ПП', invoices60d: 120, source: 'накладні', ready: true } });
      if (view === 'terminal') return send(200, { ok: true, terminal: terminal() });
      if (view === 'payment') {
        // queued → sent → paid (1C posts it), one step per poll.
        state.paymentPolls += 1;
        const payment = state.payment;
        if (payment.status === 'queued') payment.status = 'sent';
        else if (payment.kind === 'refund' && payment.status === 'sent') {
          const sale = state.operations.find((item) => item.id === payment.invoiceId);
          const lines = payment.lines.map((line) => ({ ...sale.lines.find((item) => item.code === line.code), quantity: line.quantity, sum: payment.amount }));
          const returned = { kind: 'return', admin: 'Олена', note: 'PAX повернення RRN 601234567999', baseId: sale.id, id: '6f1c2d3e-0000-4000-8000-0000000000aa', number: 'РТ-000901', date: new Date().toISOString(), posted: true, cancelled: false, sum: payment.amount, lines };
          state.operations = [returned, ...state.operations];
          Object.assign(payment, { status: 'paid', rrn: '601234567999', cardMask: '9838', returnNumber: returned.number });
        } else if (payment.status === 'sent' && state.paymentPolls >= 2) {
          Object.assign(payment, { status: 'paid', rrn: '601234567890', approvalCode: '123456', cardMask: '9838' });
          state.operations = state.operations.map((operation) => (operation.id === payment.invoiceId ? { ...operation, posted: true, note: 'PAX RRN 601234567890' } : operation));
          state.fiscal.push({ key: payment.invoiceId, kind: 'sell', invoiceNumber: payment.invoiceNumber, receiptId: 'r1', status: 'done', total: payment.amount, payment: 'card', createdAt: Date.now(), fiscalCode: 'TEST-FN-1', taxUrl: 'https://cabinet.tax.gov.ua/cashregs/check', printed: 'done' });
        }
        return send(200, { ok: true, payment });
      }
      const q = (url.searchParams.get('q') || '').toUpperCase().replace(/\s+/g, '');
      if (barcodes[q]) return send(200, { ok: true, source: '1c', items: [product(barcodes[q])] });
      const item = products[q];
      return send(200, { ok: true, source: 'search', items: item ? [product(item)] : [] });
    }
    const body = JSON.parse(raw);
    const operation = (kind, extra) => ({ kind, admin: 'Олена', note: '', id: `6f1c2d3e-0000-4000-8000-${String(state.operations.length + 1).padStart(12, '0')}`, number: `РТ-00012${state.operations.length + 1}`, date: new Date().toISOString(), posted: kind !== 'sale', cancelled: false, sum: 0, lines: [], ...extra });
    switch (body.op) {
      case 'post':
        state.posts.push(body);
        state.operations = state.operations.map((item) => (item.id === body.id ? { ...item, posted: true } : item));
        return send(200, { ok: true, invoice: state.operations.find((item) => item.id === body.id) });
      case 'cancel':
        state.operations = state.operations.map((item) => (item.id === body.id ? { ...item, cancelled: true } : item));
        return send(200, { ok: true, invoice: state.operations.find((item) => item.id === body.id) });
      case 'refund': {
        const sale = state.operations.find((item) => item.id === body.id);
        state.refunds.push(body);
        const lines = body.lines ?? sale.lines.map((line) => ({ code: line.code, quantity: line.quantity }));
        const amount = lines.reduce((sum, line) => sum + sale.lines.find((item) => item.code === line.code).price * line.quantity, 0);
        state.payment = { id: 'PR0001TEST', kind: 'refund', invoiceId: sale.id, invoiceNumber: sale.number, amount, admin: 'Олена', status: 'queued', createdAt: Date.now(), lines };
        return send(200, { ok: true, payment: state.payment });
      }
      case 'prro-settings':
        state.prroSaves.push(body.settings);
        Object.assign(state.prro, { enabled: true, ready: true, licenseKey: '•••• 7890', hasPin: true, printOnPax: body.settings.printOnPax });
        state.prroShift = { status: 'CLOSED', serial: null, openedAt: null };
        return send(200, { ok: true, settings: state.prro });
      case 'prro-open':
        state.prroShift = { status: 'OPENED', serial: 7, openedAt: new Date().toISOString() };
        return send(200, { ok: true, shift: state.prroShift });
      case 'pair-terminal':
        state.paired = true;
        return send(200, { ok: true, token: 'bridge-token-shown-once' });
      case 'pay': {
        state.pays.push(body);
        const invoice = state.operations.find((item) => item.id === body.id);
        state.payment = { id: 'PZ0001TEST', invoiceId: invoice.id, invoiceNumber: invoice.number, amount: invoice.sum, admin: 'Олена', status: 'queued', createdAt: Date.now() };
        state.paymentPolls = 0;
        return send(200, { ok: true, payment: state.payment });
      }
      case 'move': {
        state.moves.push(body);
        const lines = body.lines.map((line) => ({ code: line.code, name: byCode[line.code].Назва, quantity: line.quantity, price: 0, sum: 0 }));
        const moved = operation(body.kind, { lines, note: body.reason ? `Причина: ${body.reason}` : '' });
        state.operations = [moved, ...state.operations];
        return send(200, { ok: true, invoice: moved, repeated: false });
      }
      case 'barcode':
        state.attached.push(body);
        return send(200, { ok: true, existed: false });
      default: {
        const unit = (code) => (body.promo !== false && byCode[code].Акція ? byCode[code].Акція : byCode[code].Ціна);
        const lines = body.lines.map((line) => ({ code: line.code, name: byCode[line.code].Назва, quantity: line.quantity, price: unit(line.code), sum: unit(line.code) * line.quantity }));
        const problems = lines.filter((line) => line.price <= 0).map((line) => `Немає ціни: ${line.code}`);
        const sum = lines.reduce((total, line) => total + line.sum, 0);
        if (body.op === 'write' && problems.length === 0) {
          state.writes.push(body);
          const written = operation('sale', { lines, sum, note: body.comment });
          state.operations = [written, ...state.operations];
          return send(200, { ok: true, written: true, repeated: false, problems, invoice: written });
        }
        return send(200, { ok: problems.length === 0, written: false, problems, invoice: { ...operation('sale'), lines, sum } });
      }
    }
  }
  response.setHeader('Content-Type', 'text/html');
  response.end('<html lang="uk"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><body style="margin:0;background:#0d1928"><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });

const enabled = (page, label) =>
  page.waitForFunction((text) => [...document.querySelectorAll('button')].some((button) => button.textContent?.includes(text) && !button.disabled), label);
const search = async (page, value) => {
  await page.getByLabel('Штрихкод, код або артикул').fill(value);
  await page.getByRole('button', { name: 'Знайти' }).click();
};
/** A USB scanner: a fast burst of keys and Enter, not typed into a field. */
const scannerBurst = async (page, value) => {
  await page.locator('.shift-title').click();
  await page.keyboard.type(value, { delay: 4 });
  await page.keyboard.press('Enter');
};

try {
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(base);
    await page.getByText('Панель доступна лише адміністраторам').waitFor();
    await page.close();
  }

  for (const [width, height] of [[390, 844], [1280, 900]]) {
    reset();
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 500, acceptDownloads: true });
    await page.addInitScript(() => {
      localStorage.setItem('user_id', 'u1');
      localStorage.setItem('partson:isAdmin:u1', '1');
    });
    await page.goto(base);
    await page.getByRole('heading', { name: 'Зміна' }).waitFor();
    await page.getByText('Олена · склад П2').waitFor();
    await page.getByText('Сьогодні таких операцій ще немає').waitFor();
    assert.ok(await page.getByRole('button', { name: 'Сканувати камерою' }).isVisible());

    // Pair the bridge: confirm, token shown once, the pill turns online.
    await page.getByRole('button', { name: 'PAX не підключено' }).click();
    await page.getByRole('link', { name: 'Запуск (.cmd)' }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Програма-міст (.ps1)' }).getAttribute('href'), '/downloads/partson-pax-bridge.ps1');
    await page.getByRole('button', { name: 'Підключити програму-міст' }).click();
    assert.equal(await page.getByRole('button', { name: 'Кабель USB' }).getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', { name: 'Wi-Fi', exact: true }).click();
    await page.getByText('Підключіть PAX до тієї ж Wi-Fi мережі').waitFor();
    await page.getByRole('button', { name: 'Кабель USB' }).click();
    await page.getByText('дати драйвер USB для PAX').waitFor();
    await page.getByRole('button', { name: 'Створити токен' }).click();
    // One file holds the site and the token: the bridge needs no questions.
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Файл налаштувань (.json)' }).click()]);
    assert.equal(download.suggestedFilename(), 'partson-pax-bridge.json');
    const config = JSON.parse(readFileSync(await download.path(), 'utf8'));
    assert.deepEqual(config, { site: base, connection: 'auto', merchantId: '0', token: 'plain:bridge-token-shown-once' });
    await page.getByText('Показати токен для ручного налаштування').click();
    await page.getByText('bridge-token-shown-once').waitFor();
    await page.getByRole('button', { name: 'PAX A930 на зв\'язку · USB' }).waitFor();
    if (shotDir) await page.screenshot({ path: `${shotDir}/shift-terminal-${width}.png`, fullPage: true });
    await page.getByRole('button', { name: 'PAX A930 на зв\'язку · USB' }).click();

    // Sale: article search → add → 1C total; promo on by default (700), off → 778.
    await search(page, 'oc 90');
    await page.getByText('Схожі товари за «oc 90»').waitFor();
    await page.getByRole('button', { name: 'Додати Фільтр масляний KNECHT OC 90' }).click();
    await page.getByText('акція 350,00 ₴').waitFor();
    await page.getByRole('button', { name: 'Більше' }).click();
    await page.locator('.shift-total-sum', { hasText: '700,00 ₴' }).waitFor();
    await page.getByLabel('Акційні ціни (ціна партнера, де є акція)').uncheck();
    await page.locator('.shift-total-sum', { hasText: '778,00 ₴' }).waitFor();
    await enabled(page, 'Створити накладну');

    // A product without a price blocks the invoice.
    await search(page, 'noprice');
    await page.getByRole('button', { name: 'Додати Свічка запалювання NGK BKR6E' }).click();
    await page.getByText('Немає ціни: 00-00000555').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Створити накладну' }).isDisabled(), true);
    await page.getByRole('button', { name: 'Прибрати Свічка запалювання NGK BKR6E' }).click();
    await enabled(page, 'Створити накладну');
    await page.locator('#shift-comment').fill('Іван');
    if (shotDir) await page.screenshot({ path: `${shotDir}/shift-draft-${width}.png`, fullPage: true });

    // Create → payment card → send to PAX → paid; posted in the log with the admin's name.
    await page.getByRole('button', { name: 'Створити накладну' }).click();
    await page.getByText('Накладна № РТ-000121').waitFor();
    assert.equal(await page.locator('.shift-pay-sum').textContent(), '778,00 ₴');
    assert.equal(state.writes.length, 1);
    assert.match(state.writes[0].key, /^[0-9a-z-]{8,40}$/i);
    assert.deepEqual(state.writes[0].lines, [{ code: '00-00000079', quantity: 2 }], 'The phone sends codes and quantities, never prices');
    assert.equal(state.writes[0].promo, false);
    await page.getByText('Відскануйте товар, який купують').waitFor();
    await page.getByRole('button', { name: 'Надіслати суму на PAX' }).click();
    await page.getByText('Сума на терміналі').waitFor();
    if (shotDir) await page.screenshot({ path: `${shotDir}/shift-paying-${width}.png`, fullPage: true });
    await page.getByText('Оплачено · картка *9838 · RRN 601234567890').waitFor({ timeout: 8000 });
    assert.deepEqual(state.pays, [{ op: 'pay', id: '6f1c2d3e-0000-4000-8000-000000000001' }]);
    await page.locator('.shift-op', { hasText: 'Олена' }).getByText('Оплачено', { exact: true }).waitFor();
    if (shotDir) await page.screenshot({ path: `${shotDir}/shift-paid-${width}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Наступний покупець' }).click();

    // A second invoice is cancelled from the log.
    await search(page, 'oc 90');
    await page.getByRole('button', { name: 'Додати Фільтр масляний KNECHT OC 90' }).click();
    await enabled(page, 'Створити накладну');
    await page.getByRole('button', { name: 'Створити накладну' }).click();
    await page.getByText('Накладна № РТ-000122').waitFor();
    assert.equal(state.writes[1].promo, true, 'A new invoice starts with promo prices again');
    await page.getByRole('button', { name: 'Скасувати накладну № РТ-000122' }).click();
    await page.getByText('Скасовано', { exact: true }).waitFor();

    // Paid in cash without the PAX: the form of payment goes to the ПРРО receipt.
    await search(page, 'oc 90');
    await page.getByRole('button', { name: 'Додати Фільтр масляний KNECHT OC 90' }).click();
    await enabled(page, 'Створити накладну');
    await page.getByRole('button', { name: 'Створити накладну' }).click();
    await page.getByText('Накладна № РТ-000123').waitFor();
    await page.getByRole('button', { name: 'Оплачено без PAX (готівка або вручну)' }).click();
    await page.getByRole('button', { name: 'Готівкою' }).click();
    await page.getByText('Накладну проведено, залишки списано.').waitFor();
    assert.deepEqual(state.posts, [{ op: 'post', id: '6f1c2d3e-0000-4000-8000-000000000003', payType: 'cash' }]);
    await page.getByRole('button', { name: 'Наступний покупець' }).click();

    // ПРРО: licence key and PIN are sent once, never shown back; the shift opens.
    await page.getByRole('button', { name: 'ПРРО вимкнено' }).click();
    await page.getByLabel('Ключ ліцензії каси').fill('test-license-1234567890');
    await page.getByLabel('PIN-код касира').fill('1234');
    await page.getByRole('button', { name: 'Увімкнути ПРРО' }).click();
    await page.getByText('Налаштування збережено').waitFor();
    assert.deepEqual(state.prroSaves[0], { enabled: true, printOnPax: true, licenseKey: 'test-license-1234567890', pinCode: '1234', login: '', password: '-' });
    await page.locator('#shift-prro').getByText('•••• 7890').waitFor();
    await page.getByRole('button', { name: 'Відкрити зміну зараз' }).click();
    await page.getByRole('button', { name: 'Зміна ПРРО № 7 відкрита' }).waitFor();
    await page.getByRole('button', { name: 'Закрити зміну (Z-звіт)' }).waitFor();
    if (shotDir) await page.screenshot({ path: `${shotDir}/shift-prro-${width}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Зміна ПРРО № 7 відкрита' }).click();

    // The paid sale carries its fiscal receipt; a return of one of two goes back to the card.
    await page.locator('.shift-fiscal', { hasText: 'ФН TEST-FN-1' }).waitFor();
    await page.getByRole('button', { name: 'Повернення за накладною № РТ-000121' }).click();
    const returnCard = page.locator('.shift-pay', { hasText: 'Повернення за № РТ-000121' });
    await returnCard.locator('.shift-total-sum', { hasText: '778,00 ₴' }).waitFor();
    await returnCard.getByRole('button', { name: 'Менше' }).click();
    await returnCard.locator('.shift-total-sum', { hasText: '389,00 ₴' }).waitFor();
    if (shotDir) await page.screenshot({ path: `${shotDir}/shift-return-${width}.png`, fullPage: true });
    await returnCard.getByRole('button', { name: 'Повернути на картку через PAX' }).click();
    await returnCard.getByText(/Кошти повернено на картку \*9838\. Повернення № РТ-000901 проведено в 1С/).waitFor({ timeout: 8000 });
    assert.equal(state.refunds.length, 1);
    assert.deepEqual(state.refunds[0].lines, [{ code: '00-00000079', quantity: 1 }]);
    assert.match(state.refunds[0].key, /^[0-9a-z-]{8,40}$/i);
    await page.locator('.shift-op[data-kind="return"]', { hasText: 'РТ-000901' }).getByText('Повернено', { exact: true }).waitFor();
    await page.getByText(/Повернено 389,00 ₴/).waitFor();
    if (shotDir) await page.screenshot({ path: `${shotDir}/shift-returned-${width}.png`, fullPage: true });
    await returnCard.getByRole('button', { name: 'Готово' }).click();

    // Прихід: a hardware scanner burst adds the product straight away.
    await page.getByRole('navigation', { name: 'Режим' }).getByRole('button', { name: 'Прихід' }).click();
    await scannerBurst(page, '4009026000012');
    await page.locator('.shift-draft').getByText('Фільтр масляний KNECHT OC 90').waitFor();
    await scannerBurst(page, '4009026000012');
    await page.getByRole('button', { name: 'Оприходувати · 2 шт.' }).click();
    await page.getByRole('button', { name: 'Так, оприходувати' }).click();
    await page.getByText(/Оприходовано 2 шт\. · документ № РТ-00012\d проведено в 1С/).waitFor();
    assert.equal(state.moves[0].kind, 'in');
    assert.deepEqual(state.moves[0].lines, [{ code: '00-00000079', quantity: 2 }]);

    // Списання: needs a reason.
    await page.getByRole('navigation', { name: 'Режим' }).getByRole('button', { name: 'Списання' }).click();
    await search(page, 'oc 90');
    await page.getByRole('button', { name: 'Додати Фільтр масляний KNECHT OC 90' }).click();
    assert.equal(await page.getByRole('button', { name: 'Списати · 1 шт.' }).isDisabled(), true, 'No reason → no write-off');
    await page.getByRole('button', { name: 'Брак' }).click();
    if (shotDir) await page.screenshot({ path: `${shotDir}/shift-out-${width}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Списати · 1 шт.' }).click();
    await page.getByRole('button', { name: 'Так, списати' }).click();
    await page.getByText(/Списано 1 шт\./).waitFor();
    assert.equal(state.moves[1].kind, 'out');
    assert.equal(state.moves[1].reason, 'Брак');

    // An unknown barcode in Продаж offers to attach it; Штрихкод mode attaches it.
    await page.getByRole('navigation', { name: 'Режим' }).getByRole('button', { name: 'Продаж' }).click();
    await scannerBurst(page, '4820001112223');
    await page.getByText('Штрихкод 4820001112223 не прив\'язаний до товару').waitFor();
    await page.getByRole('button', { name: 'Прив\'язати', exact: true }).click();
    await page.locator('.shift-barcode-value', { hasText: '4820001112223' }).waitFor();
    await search(page, 'oc 90');
    await page.getByRole('button', { name: 'Прив\'язати штрихкод до Фільтр масляний KNECHT OC 90' }).click();
    await page.getByText('Штрихкод 4820001112223 прив\'язано: Фільтр масляний KNECHT OC 90').waitFor();
    assert.deepEqual(state.attached, [{ op: 'barcode', code: '00-00000079', barcode: '4820001112223' }]);

    // The log filter shows one kind.
    await page.getByRole('group', { name: 'Показати' }).getByRole('button', { name: 'Списання' }).click();
    assert.equal(await page.locator('.shift-op').count(), 1);
    if (shotDir) await page.screenshot({ path: `${shotDir}/shift-log-${width}.png`, fullPage: true });

    if (width < 500) {
      const small = await page.$$eval('main button, main a', (items) =>
        items.map((item) => item.getBoundingClientRect()).filter((rect) => rect.width > 0 && (rect.height < 44 || rect.width < 44)).length);
      assert.equal(small, 0, 'Controls are at least 44px');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `No horizontal scroll (${overflow}px)`);
    }
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log('admin shift panel: ok');
