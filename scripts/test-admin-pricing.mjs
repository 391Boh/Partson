// Admin overview → "Ціни й маржа": every view renders the 1C report, the
// rule editor saves/deletes, repricing previews then applies only after the
// inline confirm. Offline: bundled with esbuild, /api/admin/* is a stub.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const { chromium } = await import(process.argv[2] || 'playwright');
const shotDir = process.argv[3] || '';
const posts = [];

const harness = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import Section from './app/components/AdminPricingSection';
createRoot(document.getElementById('root')).render(
  <div className="admin-overview-window" style={{ position: 'static', containerType: 'inline-size', containerName: 'admin-overview', background: '#0d1928', color: '#dcebf6', minHeight: '100vh' }}>
    <div className="admin-overview-scroll"><Section /></div>
  </div>);`;

const result = await build({
  stdin: { contents: harness, resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true, write: false, platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /(^|\/)get-admin-token$/ }, (args) => ({ path: args.path, namespace: 'mock' }));
    b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const getAdminIdToken = async () => "offline-token";' }));
  } }],
});
const bundle = result.outputFiles[0].text;
const css = readFileSync('public/styles/dev.css');

const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };
let rules = [{ groupCode: '', groupName: '', producerId: '', producerName: '', purchaseFrom: 0, markupPercent: 35, minMarkup: 1.5, comment: 'базова' }];
const sales = (slice) => ({
  success: true, currency: 'EUR', estimate: true, from: day(29), to: day(0), slice, rowsTotal: 120,
  totals: { qty: 412, revenue: 184350.5, discount: 2310, cost: 128000, margin: 56350.5, marginPercent: 30.6, costCoveragePercent: 93.4, documents: 287, products: 240, averageCheck: 642.33 },
  previous: { qty: 380, revenue: 171200, cost: 121000, margin: 50200, documents: 270, from: day(59), to: day(30) },
  abc: { A: { products: 38, revenue: 147000, sharePercent: 79.7 }, B: { products: 52, revenue: 27600, sharePercent: 15 }, C: { products: 150, revenue: 9750, sharePercent: 5.3 } },
  daily: Array.from({ length: 30 }, (_, i) => ({ date: day(29 - i), revenue: 3000 + ((i * 1777) % 9000), margin: 900 + ((i * 577) % 2500), documents: 5 + (i % 9), qty: 8 + (i % 7) })),
  items: Array.from({ length: 12 }, (_, i) => ({ key: 'k' + i, code: '00-0000' + (1000 + i), name: slice === 'товар' ? 'Колодки гальмівні передні Bosch 0 986 494 ' + i : 'Гальмівна система ' + i, article: 'BP' + (300 + i), qty: 30 - i, revenue: 21000 - i * 1500, discount: 120, cost: i === 3 ? 0 : 15000 - i * 1100, margin: 6000 - i * 400, marginPercent: i === 5 ? 9.2 : 28.6 - i, costCoveragePercent: 100, sharePercent: 11.4 - i * 0.8, documents: 20 - i, products: 4 + i, abc: i < 5 ? 'A' : 'B' })),
});
const reports = {
  dead: { success: true, days: 90, since: day(90), costCurrency: 'EUR', retailCurrency: 'EUR',
    summary: { stockItems: 2140, stockCost: 1850000, stockRetailEuro: 61000, deadItems: 612, deadQty: 1480, deadCost: 412500, deadRetailEuro: 14200, deadCostPercent: 22.3,
      buckets: { never: 140, d90_180: 210, d180_365: 160, over365: 102 }, bucketCost: { never: 98000, d90_180: 120000, d180_365: 101000, over365: 93500 } },
    items: Array.from({ length: 8 }, (_, i) => ({ code: '00-0000' + (2000 + i), name: 'Амортизатор задній газовий KYB ' + i, article: 'KYB-34' + i, group: 'Амортизатори', qty: 4 - (i % 3), cost: 9800 - i * 700, priceEuro: 58.4, retailEuro: 233.6, lastSale: i % 2 ? day(200 + i) : '', lastReceipt: day(400), idleDays: 200 + i * 20, bucket: i % 2 ? 'd180_365' : 'never' })) },
  quality: { success: true, currency: 'EUR', minMarginPercent: 10,
    summary: { products: 7180, withPrice: 6650, inStock: 2140, withoutCriticalIssues: 6890, healthPercent: 96 },
    checks: [
      { key: 'inStockNoPrice', title: 'У наявності, але без ціни — не продається на сайті', critical: true, count: 41, percent: 0.6, items: [{ code: '00-00003001', name: 'Фільтр масляний MANN W 712/75', article: 'W712/75', price: 0, purchase: 3.1, promo: 0, stock: 6 }] },
      { key: 'belowCost', title: 'Ціна продажу нижча за закупівельну', critical: true, count: 3, percent: 0, items: [{ code: '00-00003002', name: 'Свічка запалювання NGK', article: 'BKR6E', price: 2.1, purchase: 2.4, promo: 0, stock: 12 }] },
      { key: 'lowMargin', title: 'Маржа нижче 10%', critical: false, count: 88, percent: 1.2, items: [] },
      { key: 'noPhoto', title: 'Без фото в 1С', critical: false, count: 1210, percent: 16.9, items: [] },
    ] },
  history: { success: true, currency: 'EUR', from: day(30), article: '',
    bySource: [{ source: 'Сайт', count: 14 }, { source: 'Правила націнки', count: 230 }, { source: '1С', count: 6 }],
    items: [
      { date: day(0) + 'T11:32:10', article: 'BP301', code: '00-00001001', price: 24.5, purchase: 16, promo: 0, previousPrice: 22, previousPurchase: 16, previousPromo: 0, source: 'Правила націнки', user: 'site' },
      { date: day(1) + 'T09:12:00', article: 'W712/75', code: '00-00003001', price: 5.2, purchase: 3.4, promo: 4.9, previousPrice: 5.2, previousPurchase: 3.1, previousPromo: 0, source: '1С', user: 'Оксана' },
    ] },
};
const reprice = (apply) => ({ success: true, applied: apply, currency: 'EUR',
  summary: { checked: 3120, withoutRule: 0, unchanged: 2400, increase: 512, decrease: 0, skippedDecrease: 208, written: apply ? 512 : 0, errors: 0 },
  items: Array.from({ length: 6 }, (_, i) => ({ code: '00-0000' + (4000 + i), name: 'Ремінь ГРМ Gates ' + i, article: 'K015' + i, purchase: 20 + i, current: 25 + i, next: 27 + i * 1.35, changePercent: 8 + i, rule: 'усі групи · усі виробники: +35%, не менше +1.5', written: apply })),
  promoConflicts: [{ code: '00-00004001', article: 'K0151', promo: 28, next: 28.35 }], writeErrors: [] });

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://x');
  if (url.pathname === '/bundle.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(bundle); return; }
  if (url.pathname === '/style.css') { response.setHeader('Content-Type', 'text/css'); response.end(css); return; }
  if (url.pathname.startsWith('/api/')) {
    let raw = ''; for await (const chunk of request) raw += chunk;
    response.setHeader('Content-Type', 'application/json');
    assert.equal(request.headers.authorization, 'Bearer offline-token');
    await new Promise((r) => setTimeout(r, 120));
    if (url.pathname === '/api/admin/catalog-groups') return response.end(JSON.stringify({ ok: true, groups: [{ code: 'G1', name: 'Гальмівна система', parentCode: '', products: 10 }, { code: 'G2', name: 'Колодки', parentCode: 'G1', products: 5 }] }));
    if (url.pathname === '/api/admin/producers') return response.end(JSON.stringify({ ok: true, producers: [{ id: 'P1', name: 'Bosch', products: 9 }, { id: 'P2', name: 'TRW', products: 4 }] }));
    if (request.method === 'POST') {
      const body = JSON.parse(raw); posts.push(body);
      if (body.op === 'saveRule') { rules = [...rules, { groupCode: body.groupCode, groupName: body.groupName, producerId: body.producerId, producerName: body.producerName, purchaseFrom: Number(body.purchaseFrom), markupPercent: Number(body.markupPercent), minMarkup: Number(body.minMarkup), comment: body.comment }]; return response.end(JSON.stringify({ ok: true, items: rules })); }
      if (body.op === 'deleteRule') { rules = rules.filter((r) => !(r.groupCode === body.groupCode && r.producerId === body.producerId && r.purchaseFrom === Number(body.purchaseFrom))); return response.end(JSON.stringify({ ok: true, items: rules })); }
      if (body.op === 'reprice') return response.end(JSON.stringify({ ok: true, ...reprice(body.apply) }));
    }
    const view = url.searchParams.get('view');
    if (view === 'sales') return response.end(JSON.stringify({ ok: true, ...sales(url.searchParams.get('slice')) }));
    if (view === 'rules') return response.end(JSON.stringify({ ok: true, items: rules }));
    if (view === 'quality') return response.end(JSON.stringify({ ok: true, ...reports.quality, minMarginPercent: Number(url.searchParams.get('minMargin')) }));
    return response.end(JSON.stringify({ ok: true, ...reports[view] }));
  }
  response.setHeader('Content-Type', 'text/html');
  response.end('<html lang="uk"><link rel="stylesheet" href="/style.css"><body style="margin:0;background:#0d1928"><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [390, 880]) {
    rules = rules.slice(0, 1); posts.length = 0;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto(base);
    await page.getByText('Валова маржа').waitFor();
    await page.getByText('Колодки гальмівні передні Bosch 0 986 494 0').waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `horizontal overflow ${overflow}px at ${width}`);
    if (shotDir) await page.screenshot({ path: `${shotDir}/sales-${width}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Групи', exact: true }).click();
    await page.getByText('Гальмівна система 0').waitFor();

    await page.getByRole('button', { name: 'Неліквід' }).click();
    await page.getByText('Заморожено в залишку').waitFor();
    if (shotDir) await page.screenshot({ path: `${shotDir}/dead-${width}.png`, fullPage: true });

    await page.getByRole('button', { name: 'Перевірка цін' }).click();
    await page.getByText('Без критичних проблем').waitFor();
    await page.getByText('У наявності, але без ціни').click();
    await page.getByText('Фільтр масляний MANN W 712/75').waitFor();
    if (shotDir) await page.screenshot({ path: `${shotDir}/quality-${width}.png`, fullPage: true });

    await page.getByRole('button', { name: 'Націнка' }).click();
    await page.getByText('Правила (1)').waitFor();
    await page.locator('.pricing-form select').first().selectOption('G2');
    await page.locator('.pricing-form select').nth(1).selectOption('P1');
    await page.getByLabel('Націнка, %').fill('42,5');
    await page.getByRole('button', { name: 'Додати правило' }).click();
    await page.getByText('Правила (2)').waitFor();
    const save = posts.find((p) => p.op === 'saveRule');
    assert.equal(save.groupCode, 'G2'); assert.equal(save.producerId, 'P1'); assert.equal(save.markupPercent, '42.5'); assert.equal(save.groupName, 'Колодки');
    await page.getByRole('button', { name: 'Попередній перегляд' }).click();
    await page.getByText('Ремінь ГРМ Gates 0').waitFor();
    assert.equal(posts.at(-1).apply, false);
    assert.equal(posts.at(-1).allowDecrease, false);
    await page.getByRole('button', { name: /Застосувати 512 змін/ }).click();
    assert.equal(posts.filter((p) => p.op === 'reprice').length, 1, 'confirm step must not write');
    if (shotDir) await page.screenshot({ path: `${shotDir}/rules-${width}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Так, записати' }).click();
    await page.getByText(/Записано 512 цін/).waitFor();
    assert.equal(posts.at(-1).apply, true);
    // delete the new rule through the inline confirm
    await page.getByRole('button', { name: 'Видалити правило' }).nth(1).click();
    await page.getByRole('button', { name: 'Видалити', exact: true }).click();
    await page.getByText('Правила (1)').waitFor();

    await page.getByRole('button', { name: 'Історія цін' }).click();
    await page.getByText('Правила націнки 230').waitFor().catch(async () => { await page.getByText('Правила націнки').first().waitFor(); });
    await page.getByText('W712/75').waitFor();
    if (shotDir) await page.screenshot({ path: `${shotDir}/history-${width}.png`, fullPage: true });
    assert.deepEqual(errors, [], errors.join('\n'));
    console.log(`ok ${width}px`);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
