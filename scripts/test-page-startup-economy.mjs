import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from './test-browser.mjs';

const origin = process.env.TEST_ORIGIN;
assert(origin, 'Set TEST_ORIGIN to an explicitly chosen production preview.');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = [];
const targets = { '/groups': 'groups', '/manufacturers': 'manufacturers', '/auto': 'auto', '/nove-nadkhodzhennya': 'arrivals', '/blog': 'blog', '/product/filtr-povitryanyy-megane-02-af1912': 'product' };
try {
  for (const width of [390, 1440]) for (const [path, target] of Object.entries(targets)) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const errors = [], requests = [], cssHeaders = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => requests.push(new URL(request.url())));
    page.on('response', response => {
      if (new URL(response.url()).pathname.startsWith(`/styles/critical-${target}.`)) cssHeaders.push(response.headers()['cache-control']);
    });
    await page.addInitScript(() => {
      document.cookie = 'partson_analytics_consent=denied; Path=/';
      document.cookie = 'partson_advertising_consent=denied; Path=/';
      window.startupCls = 0;
      new PerformanceObserver(list => list.getEntries().forEach(entry => {
        if (!entry.hadRecentInput) window.startupCls += entry.value;
      })).observe({ type: 'layout-shift', buffered: true });
    });
    // Make the full sheet arrive late: the route-specific critical subset
    // must already be sufficient for the visible page.
    await page.route('**/styles/site.*.css', async route => {
      await new Promise(resolve => setTimeout(resolve, 1200));
      await route.continue().catch(() => {});
    });
    const response = await page.goto(origin + path, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.locator('h1:visible').first().waitFor();
    await page.waitForTimeout(3500);
    const metrics = await page.evaluate(() => ({
      cls: Number(window.startupCls.toFixed(6)),
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
    }));
    const speculativePaths = requests.filter(url => url.searchParams.has('_rsc')).map(url => url.pathname);
    assert.equal(response.status(), 200, path);
    assert(cssHeaders.some(value => value?.includes('immutable')), `${path}: critical styles reuse the browser cache`);
    assert.deepEqual(speculativePaths, [], `${path}: cards and directory navigation must wait for intent`);
    assert.equal(await page.locator('link[data-precedence="site"]').count(), 0,
      'The initial document must not hoist a second render-blocking copy of site CSS');
    if (target === 'product') {
      assert(!requests.some(url => url.pathname.startsWith('/styles/critical-home.')), 'Product breadcrumbs must not download homepage CSS before navigation intent');
      assert(!requests.some(url => url.pathname.includes('manufacturers-warehouse')), 'The producer link must not download directory artwork before intent');
    }
    assert(metrics.cls < 0.001, `${width}px ${path}: CLS ${metrics.cls}`);
    assert.equal(metrics.overflow, false, `${width}px ${path}: no page overflow`);
    assert.deepEqual(errors, [], path);
    report.push({ width, path, requests: requests.length, speculativePaths, ...metrics });
    await page.screenshot({ path: `/tmp/partson-startup-${target}-${width}.png` });
    console.log(JSON.stringify(report.at(-1)));
    await page.close();
  }
  console.log('PASS startup: route-specific cached CSS, bounded speculation, stable delayed styles, no overflow or runtime errors');
} finally {
  await mkdir('output/performance/2026-11-30', { recursive: true });
  await writeFile('output/performance/2026-11-30/startup-regression.json', JSON.stringify(report, null, 2));
  await browser.close();
}
