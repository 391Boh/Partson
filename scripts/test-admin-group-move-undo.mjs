import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
const { chromium } = await import(process.argv[2] || './test-browser.mjs');

// Moving products to another group can be taken back: "Скасувати" sends the
// moved codes back into the dialog's own group and reloads its list.
const result = await build({
  stdin: { contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Group from './app/components/AdminGroupProductsDialog';
    const groups=[{code:'g1',name:'Гальма',path:[]},{code:'g2',name:'Фільтри',path:[]}];
    const inGroup={g1:new Set(['p1','p2','p3'])};
    window.__calls=[];window.__moved=[];
    const authorizedFetch=async(url,init)=>{
      if(!init){return {products:[...inGroup.g1].map(code=>({code,article:code.toUpperCase(),name:'Товар '+code,producer:'X',quantity:1}))};}
      const body=JSON.parse(init.body);window.__calls.push(body);
      for(const code of body.codes){ if(body.groupCode==='g1') inGroup.g1.add(code); else inGroup.g1.delete(code); }
      return {ok:true,moved:body.codes,skipped:[]};
    };
    createRoot(document.getElementById('root')).render(<Group group={groups[0]} groups={groups} authorizedFetch={authorizedFetch}
      onClose={()=>{}} onMoved={(from,to,count)=>window.__moved.push([from,to,count])}/>);`, resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true, write: false, platform: 'browser', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const server = http.createServer((req, res) => {
  if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript; charset=utf-8'); res.end(result.outputFiles[0].text); }
  else if (req.url === '/style.css') { res.setHeader('Content-Type', 'text/css'); res.end(readFileSync('public/styles/dev.css')); }
  else { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="root"></div><script src="/bundle.js"></script></html>'); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = []; page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByLabel('Вибрати «Товар p1»').check();
    await page.getByLabel('Вибрати «Товар p2»').check();
    await page.getByPlaceholder(/Куди перенести/).fill('Фільт');
    await page.getByRole('option').getByRole('button', { name: /Фільтри/ }).click();
    await page.getByRole('button', { name: /^Перенести/ }).click();
    await page.getByText('Перенесено в «Фільтри»: 2.').waitFor();
    assert.equal(await page.getByLabel('Вибрати «Товар p1»').count(), 0);
    await page.screenshot({ path: `/tmp/partson-group-move-${width}.png` });
    await page.getByRole('button', { name: 'Скасувати' }).click();
    await page.getByText('Скасовано: повернуто з «Фільтри» 2.').waitFor();
    await page.getByLabel('Вибрати «Товар p1»').waitFor();
    const calls = await page.evaluate(() => window.__calls);
    assert.deepEqual(calls, [{ codes: ['p1', 'p2'], groupCode: 'g2' }, { codes: ['p1', 'p2'], groupCode: 'g1' }]);
    assert.deepEqual(await page.evaluate(() => window.__moved), [['g1', 'g2', 2], ['g2', 'g1', 2]], 'Group counts follow both moves');
    assert.equal(await page.getByRole('button', { name: 'Скасувати' }).count(), 0, 'An undo is not offered twice');
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Group move undo passed at 390 and 1440 px: products return to their group, counts follow.');
} finally {
  await browser.close();
  server.close();
}
