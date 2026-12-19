import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
const { chromium } = await import(process.argv[2] || './test-browser.mjs');

// The admin "Імпорт / експорт" tab against a mocked API: file → preview →
// sequential bulk saves with `expected` → one finish call; conflict and
// below-cost rows are reported per row, never overwritten.
const result = await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Panel from './app/components/AdminCatalogImportExport';
    createRoot(document.getElementById('root')).render(<div style={{maxWidth:720,margin:'0 auto',padding:12,background:'#07101d',minHeight:'100vh'}}><Panel/></div>);
  ` },
  bundle: true, write: false, platform: 'browser', jsx: 'automatic', define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'mocks', setup(b) {
    b.onResolve({ filter: /^app\/lib\/get-admin-token$/ }, () => ({ path: 'token', namespace: 'mock' }));
    b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ loader: 'js', contents: 'export const getAdminIdToken=async()=>"offline-admin-token";' }));
  } }],
});

const requests = [];
const server = http.createServer((req, res) => {
  if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript; charset=utf-8'); res.end(result.outputFiles[0].text); return; }
  if (req.url === '/style.css') { res.setHeader('Content-Type', 'text/css'); res.end(readFileSync('public/styles/dev.css')); return; }
  if (req.url.startsWith('/api/')) {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const json = body ? JSON.parse(body) : null;
      requests.push({ url: req.url, auth: req.headers.authorization, bulk: req.headers['x-partson-bulk'], body: json });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/admin/catalog-import' && json.action === 'preview') {
        const current = {
          'A-1': { name: 'Фільтр масляний', article: 'W712', producer: 'MANN', priceEuro: 7.2, costPriceEuro: 5, quantity: 3 },
          'A-2': { name: 'Колодки', article: 'GDB1330', producer: 'TRW', priceEuro: 20, costPriceEuro: 15, quantity: 1 },
          'A-3': { name: 'Свічка', article: 'BKR6E', producer: 'NGK', priceEuro: 4, costPriceEuro: 3, quantity: 10 },
          'A-4': { name: 'Ремінь', article: 'CT1028', producer: 'CONTITECH', priceEuro: 30, costPriceEuro: 25, quantity: 2 },
        };
        const items = json.rows.map((row) => {
          const product = current[row.code];
          if (!product) return { line: row.line, code: row.code, found: false, changes: [], warnings: [] };
          const changes = [];
          if (row.priceEuro !== undefined && row.priceEuro !== product.priceEuro) changes.push({ field: 'priceEuro', from: product.priceEuro, to: row.priceEuro });
          if (row.quantity !== undefined && row.quantity !== product.quantity) changes.push({ field: 'quantity', from: product.quantity, to: row.quantity });
          const warnings = row.priceEuro !== undefined && row.priceEuro < product.costPriceEuro ? ['ціна продажу нижча за закупівлю'] : [];
          return { line: row.line, code: row.code, found: true, name: product.name, article: product.article, current: product, changes, warnings };
        });
        res.end(JSON.stringify({ ok: true, items }));
        return;
      }
      if (req.url === '/api/admin/catalog-import') { res.end(JSON.stringify({ ok: true })); return; }
      if (req.url === '/api/product-update') {
        if (json.Код === 'A-2') { res.statusCode = 409; res.end(JSON.stringify({ ok: false, reason: 'conflict', error: 'Товар уже змінили в 1С після відкриття форми (ціна продажу: було 20.00 €, зараз 21.00 €).' })); return; }
        res.end(JSON.stringify({ ok: true, code: json.Код, Код: json.Код }));
        return;
      }
      res.statusCode = 404; res.end('{}');
    });
    return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end('<!doctype html><html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><body style="margin:0;background:#07101d"><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const csv = '﻿Код;Назва;Ціна продажу, €;Залишок\r\nA-1;;8,50;3\r\nA-2;;22;\r\nA-3;;2,50;\r\nA-4;;30;2\r\nZZ-9;;1;1\r\nA-5;;abc;1\r\n';
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [390, 1440]) {
    requests.length = 0;
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole('button', { name: 'Обрати файл' }).waitFor();
    await page.locator('input[type=file]').setInputFiles({ name: 'zmina.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await page.getByText('рядок 7: ціна продажу: «abc»').waitFor();
    await page.getByRole('button', { name: 'Перевірити зміни' }).click();
    await page.getByText('Зміниться: 3').waitFor();
    await page.getByText('Не знайдено в 1С: 1').waitFor();
    await page.getByText('Нижче закупки: 1').waitFor();
    const preview = requests.find((item) => item.body?.action === 'preview');
    assert.equal(preview.auth, 'Bearer offline-admin-token');
    assert.deepEqual(preview.body.rows.map((row) => row.code), ['A-1', 'A-2', 'A-3', 'A-4', 'ZZ-9'], 'Invalid lines are not sent');
    await page.screenshot({ path: `/tmp/partson-import-preview-${width}.png`, fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `No horizontal overflow at ${width}px`);

    await page.getByRole('button', { name: /Записати 3 зміни в 1С/ }).click();
    await page.getByText(/Збережено 1 з 3, змінені в 1С іншими: 1, пропущено \(нижче закупки\): 1\./).waitFor({ timeout: 15_000 });
    const saves = requests.filter((item) => item.url === '/api/product-update');
    assert.deepEqual(saves.map((item) => item.body.Код), ['A-1', 'A-2'], 'Below-cost row is skipped without the permission');
    assert.ok(saves.every((item) => item.bulk === '1'), 'Rows are saved in bulk mode');
    assert.deepEqual(saves[0].body.expected, { priceEuro: 7.2 }, 'The previewed value is sent as expected');
    assert.equal(saves[0].body.ЦінаПрод, 8.5);
    assert.equal(saves[0].body.Кількість, undefined, 'Unchanged quantity is not written');
    const finish = requests.filter((item) => item.body?.action === 'finish');
    assert.equal(finish.length, 1);
    assert.deepEqual({ applied: finish[0].body.applied, failed: finish[0].body.failed, conflicts: finish[0].body.conflicts }, { applied: 1, failed: 0, conflicts: 1 });
    await page.getByText('змінено в 1С').first().waitFor();
    await page.getByRole('button', { name: 'Перевірити файл ще раз' }).click();
    await page.getByRole('button', { name: /Записати 3 зміни в 1С/ }).waitFor();
    await page.screenshot({ path: `/tmp/partson-import-done-${width}.png`, fullPage: true });
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Admin catalog import passed at 390 and 1440 px: line errors, preview, bulk saves with expected, conflict and below-cost rows, one finish.');
} finally {
  await browser.close();
  server.close();
}
