import { chromium } from '../../../node_modules/playwright/index.mjs';
const dir = process.argv[2];
const b = await chromium.launch({ channel: 'chrome' });
for (const id of ['spec-1x1', 'spec-4x5', 'spec-9x16']) {
  const p = await b.newPage({ deviceScaleFactor: 1, viewport: { width: 1400, height: 1000 } });
  await p.goto('file://' + dir + '/brand.html');
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(400);
  await p.locator('#' + id).screenshot({ path: `${dir}/out/${id}.png` });
  await p.close();
}
await b.close();
