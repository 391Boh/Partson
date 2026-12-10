import { chromium } from '../../../node_modules/playwright/index.mjs';
const dir = process.argv[2];
const b = await chromium.launch({ channel: 'chrome' });
const ids = { 'logo-dark':4,'logo-white':4,'logo-mono-white':4,'icon':2,'avatar':1,'vin-1x1':1,'vin-4x5':1,'vin-9x16':1,'store-1x1':1,'store-9x16':1,'shop-1x1':1 };
for (const [id, scale] of Object.entries(ids)) {
  const p = await b.newPage({ deviceScaleFactor: scale, viewport: { width: 1400, height: 1000 } });
  await p.goto('file://' + dir + '/brand.html');
  await p.evaluate(() => { document.body.style.background = 'transparent'; return document.fonts.ready; });
  await p.waitForTimeout(300);
  await p.locator('#' + id).screenshot({ path: `${dir}/out/${id}.png`, omitBackground: true });
  await p.close();
}
await b.close();
