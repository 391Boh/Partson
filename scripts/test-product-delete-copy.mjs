// Product editor: "Видалити" (reversible 1C deletion mark, inline confirm,
// "Відновити") and "Копіювати" (create form pre-filled with the product's
// data and photos, article left empty and the source article rejected).
// Offline: the modals are bundled with esbuild, the API is a local stub.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import sharp from 'sharp';

const photo = await sharp({ create: { width: 320, height: 200, channels: 3, background: '#1971c2' } }).jpeg().toBuffer();
const { chromium } = await import(process.argv[2] || 'playwright');
const requests = [];

const harness = `
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import EditModal from './app/components/ProductFullEditModal';
import CreateModal from './app/components/ProductCreateModal';
function App() {
  const [edit, setEdit] = useState(true);
  const [prefill, setPrefill] = useState(null);
  useEffect(() => {
    const onCopy = (event) => { setEdit(false); setPrefill(event.detail); };
    window.addEventListener('partson:open-product-copy', onCopy);
    return () => window.removeEventListener('partson:open-product-copy', onCopy);
  }, []);
  return <>
    {edit && <EditModal isOpen onClose={() => { window.closedEditor = true; setEdit(false); }} code="TEST" article="OLD-1" name="Диск гальмівний" producer="Bosch"
      category="Запчастини" group="Гальма" subGroup="Диски" priceEuro={20} costPriceEuro={12} promoPriceEuro={0} quantity={3} description="Опис диска" />}
    {prefill && <CreateModal isOpen prefill={prefill} onClose={() => setPrefill(null)} />}
  </>;
}
createRoot(document.getElementById('root')).render(<App />);`;

const mocks = {
  'next/navigation': 'export const useRouter = () => ({ refresh: () => { window.refreshCalls = (window.refreshCalls || 0) + 1; }, push: (url) => { window.pushed = url; } }); export const usePathname = () => "/product/TEST";',
  'app/lib/get-admin-token': 'export const getAdminIdToken = async () => "offline-token";',
  'app/lib/firebase-auth-state': 'export const waitForFirebaseAuthReady = async () => ({ user: { getIdToken: async () => "offline-token" } });',
  'app/components/Data': 'export const clearBrowserCatalogCache = () => {};',
};
const result = await build({
  stdin: { contents: harness, resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true, write: false, platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^(next\/navigation|app\/lib\/get-admin-token|app\/lib\/firebase-auth-state|app\/components\/Data)$/ }, (args) => ({ path: args.path, namespace: 'mock' }));
    b.onLoad({ filter: /.*/, namespace: 'mock' }, (args) => ({ contents: mocks[args.path] }));
  } }],
});
const bundle = result.outputFiles[0].text;
const css = readFileSync('public/styles/dev.css');

const server = http.createServer(async (request, response) => {
  const url = request.url;
  if (url === '/bundle.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(bundle); return; }
  if (url === '/style.css') { response.setHeader('Content-Type', 'text/css'); response.end(css); return; }
  if (url.startsWith('/product-image/TEST') || url === '/gallery-1.jpg' || url === '/gallery-2.jpg') {
    response.setHeader('Content-Type', 'image/jpeg'); response.end(photo); return;
  }
  if (url.startsWith('/api/product-gallery')) {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ images: [{ url: '/gallery-1.jpg' }, { url: '/gallery-2.jpg' }] })); return;
  }
  if (url.startsWith('/api/')) {
    let raw = ''; for await (const chunk of request) raw += chunk;
    if (request.method === 'POST') requests.push({ url, body: raw ? JSON.parse(raw) : {} });
    response.setHeader('Content-Type', 'application/json');
    if (url === '/api/admin/product-delete') {
      await new Promise((resolve) => setTimeout(resolve, 250));
      const body = JSON.parse(raw);
      response.end(JSON.stringify({ ok: true, code: body.code, deleted: !body.restore })); return;
    }
    response.end(JSON.stringify({ suggestions: [], promoPriceEuro: null })); return;
  }
  response.setHeader('Content-Type', 'text/html');
  response.end('<html lang="uk"><link rel="stylesheet" href="/style.css"><div id="root"></div><script src="/bundle.js"></script></html>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const shots = process.env.SHOT_DIR;

try {
  for (const width of [390, 1440]) {
    requests.length = 0;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(base);
    const editor = page.getByRole('dialog', { name: 'Редагувати товар' });
    await editor.waitFor();

    // Delete: two steps, nothing sent before "Так, видалити"; Esc cancels.
    await editor.getByRole('button', { name: 'Видалити', exact: true }).click();
    assert.equal(requests.length, 0, 'The first click only asks for confirmation');
    await editor.getByText('Видалити товар?').waitFor();
    if (shots) await page.screenshot({ path: `${shots}/delete-confirm-${width}.png` });
    await page.keyboard.press('Escape');
    await editor.getByRole('button', { name: 'Видалити', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.closedEditor), undefined, 'Esc backs out of the confirmation, not the editor');

    await editor.getByRole('button', { name: 'Видалити', exact: true }).click();
    await editor.getByRole('button', { name: 'Так, видалити' }).click();
    await editor.getByText('Товар видалено', { exact: false }).waitFor();
    assert.deepEqual(requests.at(-1), { url: '/api/admin/product-delete', body: { code: 'TEST', restore: false, name: 'Диск гальмівний' } });
    assert(await editor.getByRole('button', { name: 'Зберегти', exact: true }).isDisabled(), 'A deleted product cannot be saved');
    assert(await editor.getByPlaceholder('Назва товару').isDisabled(), 'The form locks after delete');
    assert.equal(await page.evaluate(() => window.refreshCalls), 1);
    if (shots) await page.screenshot({ path: `${shots}/deleted-${width}.png` });

    // Restore brings the form back.
    await editor.getByRole('button', { name: 'Відновити' }).click();
    await editor.getByRole('button', { name: 'Відновлюємо…' }).waitFor();
    await editor.getByText('Товар видалено', { exact: false }).waitFor({ state: 'hidden' });
    await editor.getByPlaceholder('Назва товару').and(page.locator(':enabled')).waitFor();
    assert.deepEqual(requests.at(-1).body, { code: 'TEST', restore: true, name: 'Диск гальмівний' });
    assert(!(await editor.getByPlaceholder('Назва товару').isDisabled()), 'Restore unlocks the form');

    // Closing after a delete leaves the product page for the catalog.
    await editor.getByRole('button', { name: 'Видалити', exact: true }).click();
    await editor.getByRole('button', { name: 'Так, видалити' }).click();
    await editor.getByText('Товар видалено', { exact: false }).waitFor();
    await editor.getByRole('button', { name: 'Готово' }).click();
    assert.equal(await page.evaluate(() => window.pushed), '/katalog');

    // Copy (fresh page): the create form opens with the edited values.
    await page.reload();
    await editor.waitFor();
    await editor.getByPlaceholder('Назва товару').fill('Диск гальмівний задній');
    await editor.getByRole('button', { name: 'Копіювати' }).click();
    const copy = page.getByRole('dialog', { name: 'Створити товар' });
    await copy.waitFor();
    assert.equal(await editor.count(), 0, 'The editor gives way to the copy form');
    await copy.getByText('Копія товару').waitFor();
    assert.equal(await copy.getByPlaceholder('Назва товару').inputValue(), 'Диск гальмівний задній', 'Unsaved edits are copied');
    assert.equal(await copy.getByPlaceholder('OE001').inputValue(), '', 'The article starts empty');
    assert.equal(await copy.getByLabel('Продаж, €').inputValue(), '20');
    assert.equal(await copy.getByLabel('Закупівля, €').inputValue(), '12');
    await copy.getByRole('button', { name: 'Створити копію' }).waitFor({ timeout: 15000 });
    await copy.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
    const box = await copy.boundingBox();
    const metrics = await page.evaluate(() => ({ scrollX: window.scrollX, docWidth: document.documentElement.scrollWidth, transform: getComputedStyle(document.querySelector('[aria-label="Створити товар"]')).transform }));
    assert(box.x >= 0 && box.x + box.width <= width + 1, `Copy form fits the viewport: ${JSON.stringify({ box, metrics })}`);
    if (shots) await page.screenshot({ path: `${shots}/copy-${width}.png` });
    await copy.getByRole('tab', { name: 'Фото', exact: true }).click();
    assert(await copy.getByAltText('Попередній перегляд', { exact: false }).count() >= 1, 'Main photo is copied');
    assert.equal(await copy.locator('img[src^="data:image"]').count(), 3, 'Main photo and both gallery photos are staged');

    // The source article is refused before anything reaches 1C.
    await copy.getByRole('tab', { name: 'Основне', exact: true }).click();
    await copy.getByPlaceholder('OE001').fill('old-1');
    const before = requests.length;
    await copy.getByRole('button', { name: 'Створити копію' }).click();
    await copy.getByRole('alert').getByText('інший артикул', { exact: false }).waitFor();
    assert.equal(requests.length, before, 'Nothing is created with the source article');
    await page.close();
  }
  console.log('product delete/copy: ok');
} finally {
  await browser.close();
  server.close();
}
