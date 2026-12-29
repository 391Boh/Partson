// Admin "Зміна" panel UI: non-admins see the gate; an admin finds a product by
// article, adds it, sees the 1C-priced total, creates an unposted invoice (the
// idempotency key goes with it), sees the amount to enter on the terminal and
// the invoice in today's list, then cancels it. Missing 1C prices block it. Offline: bundled with esbuild, the API is a
// stub, the camera is never opened.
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
const byCode = Object.fromEntries(Object.values(products).map((item) => [item.Код, item]));
let invoices = [];
const writes = [];

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://x');
  if (url.pathname === '/bundle.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(bundle); return; }
  if (url.pathname === '/style.css') { response.setHeader('Content-Type', 'text/css'); response.end(css); return; }
  if (url.pathname === '/api/admin/shift') {
    assert.equal(request.headers.authorization, 'Bearer offline-token');
    let raw = ''; for await (const chunk of request) raw += chunk;
    response.setHeader('Content-Type', 'application/json');
    await new Promise((r) => setTimeout(r, 80));
    const send = (status, body) => { response.statusCode = status; response.end(JSON.stringify(body)); };
    const product = (item) => ({ code: item.Код, name: item.Назва, article: item.Артикул, producer: item.Виробник, price: item.Ціна, promoPrice: item.Акція, stock: item.Залишок });
    if (request.method === 'GET') {
      if (url.searchParams.get('view') === 'invoices') return send(200, { ok: true, items: invoices });
      if (url.searchParams.get('view') === 'settings') return send(200, { ok: true, settings: { customer: 'Роздрібний покупець', customerExists: true, warehouse: 'П2', shop: 'П2', organization: 'ПП', invoices60d: 120, source: 'накладні', ready: true } });
      const q = (url.searchParams.get('q') || '').toUpperCase().replace(/\s+/g, '');
      const item = products[q];
      return send(200, { ok: true, source: 'search', items: item ? [product(item)] : [] });
    }
    const body = JSON.parse(raw);
    if (body.op === 'post') {
      invoices = invoices.map((invoice) => (invoice.id === body.id ? { ...invoice, posted: true } : invoice));
      return send(200, { ok: true, invoice: invoices.find((invoice) => invoice.id === body.id) });
    }
    if (body.op === 'cancel') {
      invoices = invoices.map((invoice) => (invoice.id === body.id ? { ...invoice, cancelled: true } : invoice));
      return send(200, { ok: true, invoice: invoices.find((invoice) => invoice.id === body.id) });
    }
    const unit = (code) => (body.promo !== false && byCode[code].Акція ? byCode[code].Акція : byCode[code].Ціна);
    const lines = body.lines.map((line) => ({ code: line.code, name: byCode[line.code].Назва, quantity: line.quantity, price: unit(line.code), sum: unit(line.code) * line.quantity }));
    const problems = lines.filter((line) => line.price <= 0).map((line) => `Немає ціни: ${line.code}`);
    const invoice = { id: '', number: '', date: new Date().toISOString(), posted: false, cancelled: false, sum: lines.reduce((sum, line) => sum + line.sum, 0), lines };
    if (body.op === 'write' && problems.length === 0) {
      writes.push(body);
      const written = { ...invoice, id: '6f1c2d3e-0000-4000-8000-00000000000' + writes.length, number: 'РТ-00012' + writes.length };
      invoices = [written, ...invoices];
      return send(200, { ok: true, written: true, repeated: false, problems, invoice: written });
    }
    return send(200, { ok: problems.length === 0, written: false, problems, invoice });
  }
  response.setHeader('Content-Type', 'text/html');
  response.end('<html lang="uk"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><body style="margin:0;background:#0d1928"><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  // Not an admin: gate only, no API calls.
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(base);
    await page.getByText('Панель доступна лише адміністраторам').waitFor();
    await page.close();
  }

  for (const [width, height] of [[390, 844], [1280, 900]]) {
    invoices = []; writes.length = 0;
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 500 });
    await page.addInitScript(() => {
      localStorage.setItem('user_id', 'u1');
      localStorage.setItem('partson:isAdmin:u1', '1');
    });
    await page.goto(base);
    await page.getByRole('heading', { name: 'Зміна' }).waitFor();
    await page.getByText('Сьогодні накладних із панелі ще немає').waitFor();
    assert.ok(await page.getByRole('button', { name: 'Сканувати камерою' }).isVisible());

    // Article search → add → 1C total.
    await page.getByLabel('Штрихкод, код або артикул').fill('oc 90');
    await page.getByRole('button', { name: 'Знайти' }).click();
    await page.getByText('Схожі товари за «oc 90»').waitFor();
    await page.getByRole('button', { name: 'Додати Фільтр масляний KNECHT OC 90' }).click();
    await page.getByText('акція 350,00 ₴').waitFor();
    await page.getByRole('button', { name: 'Більше' }).click();
    // Promo on by default (700), off → regular (778).
    await page.getByText('700,00 ₴').first().waitFor();
    await page.getByLabel('Акційні ціни (ціна партнера, де є акція)').uncheck();
    await page.getByText('778,00 ₴').first().waitFor();
    await page.getByText('Покупець: Роздрібний покупець · склад П2').waitFor();
    const sendButton = page.getByRole('button', { name: 'Створити накладну' });
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((button) => button.textContent?.includes('Створити накладну') && !button.disabled));

    // A product without a 1C price blocks sending.
    await page.getByLabel('Штрихкод, код або артикул').fill('noprice');
    await page.getByRole('button', { name: 'Знайти' }).click();
    await page.getByRole('button', { name: 'Додати Свічка запалювання NGK BKR6E' }).click();
    await page.getByText('Немає ціни: 00-00000555').waitFor();
    assert.equal(await sendButton.isDisabled(), true, 'Missing 1C price blocks the invoice');
    await page.getByRole('button', { name: 'Прибрати Свічка запалювання NGK BKR6E' }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((button) => button.textContent?.includes('Створити накладну') && !button.disabled));

    if (shotDir) await page.screenshot({ path: `${shotDir}/shift-draft-${width}.png`, fullPage: true });

    // Create → invoice card with the terminal amount, key sent, draft cleared, listed today.
    await sendButton.click();
    await page.getByText('Накладна № РТ-000121 створена в 1С').waitFor();
    assert.equal(await page.locator('.shift-pay-sum').textContent(), '778,00 ₴');
    assert.equal(writes.length, 1);
    assert.match(writes[0].key, /^[0-9a-z-]{8,40}$/i);
    assert.deepEqual(writes[0].lines, [{ code: '00-00000079', quantity: 2 }], 'The phone sends codes and quantities, never prices');
    assert.equal(writes[0].promo, false);
    await page.getByText('Відскануйте штрихкод або знайдіть товар за артикулом').waitFor();
    await page.getByText('Чекає оплати', { exact: true }).waitFor();
    if (shotDir) await page.screenshot({ path: `${shotDir}/shift-sent-${width}.png`, fullPage: true });

    // «Оплачено» posts it.
    await page.locator('.shift-sent').getByRole('button', { name: 'Оплачено' }).click();
    await page.getByText('Оплату підтверджено, накладну проведено.').waitFor();
    await page.getByText('Проведено', { exact: true }).waitFor();

    // A second invoice is cancelled instead.
    await page.getByLabel('Штрихкод, код або артикул').fill('oc 90');
    await page.getByRole('button', { name: 'Знайти' }).click();
    await page.getByRole('button', { name: 'Додати Фільтр масляний KNECHT OC 90' }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((button) => button.textContent?.includes('Створити накладну') && !button.disabled));
    await page.getByRole('button', { name: 'Створити накладну' }).click();
    await page.getByText('Накладна № РТ-000122 створена в 1С').waitFor();
    assert.equal(writes[1].promo, true, 'A new invoice starts with promo prices again');
    await page.getByRole('button', { name: 'Скасувати накладну № РТ-000122' }).click();
    await page.getByText('Скасовано').waitFor();

    // Touch targets: every button is at least 44px on the phone.
    if (width < 500) {
      const small = await page.$$eval('main button', (buttons) => buttons.map((button) => button.getBoundingClientRect()).filter((rect) => rect.width > 0 && (rect.height < 44 || rect.width < 44)).length);
      assert.equal(small, 0, 'Buttons are at least 44px');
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
