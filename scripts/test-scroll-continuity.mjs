import assert from 'node:assert/strict';
import { chromium } from './test-browser.mjs';
const origin = process.env.TEST_ORIGIN;
assert(origin, 'Set TEST_ORIGIN to the chosen preview.');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.addCookies(['partson_analytics_consent', 'partson_advertising_consent'].map(name => ({ name, value: 'denied', url: origin })));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => { window.scrollDocumentMarker = Math.random(); });
    await page.goto(origin + '/inform/delivery', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-consent-hydrated'));
    await page.evaluate(async () => { await window.__partsonCssReady; await document.fonts.ready; });
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'smooth');
    assert.equal(await page.locator('html').getAttribute('data-scroll-behavior'), 'smooth');

    const marker = await page.evaluate(() => window.scrollDocumentMarker);
    await page.evaluate(() => scrollTo({ top: 900, behavior: 'instant' }));
    await page.waitForTimeout(200);
    const saved = await page.evaluate(() => scrollY);
    // Programmatic activation avoids moving the viewport to an offscreen link
    // before the router records the position being tested.
    await page.locator('main a[href="/inform/payment"]').first().evaluate(link => link.click());
    await page.waitForURL('**/inform/payment');
    await page.waitForTimeout(250);
    assert.equal(await page.evaluate(() => scrollY), 0, 'A fresh page starts immediately at the top');
    await page.goBack();
    await page.waitForURL('**/inform/delivery');
    await page.waitForTimeout(600);
    assert(Math.abs(await page.evaluate(() => scrollY) - saved) < 3, 'Back restores the reading position');
    assert.equal(await page.evaluate(() => window.scrollDocumentMarker), marker, 'The document is retained');

    await page.waitForFunction(() => document.querySelector('button[aria-label="Вгору"]')?.getAttribute('aria-hidden') === 'false');
    await page.locator('button[aria-label="Вгору"]').evaluate(button => button.click());
    await page.waitForTimeout(70);
    const middle = await page.evaluate(() => scrollY);
    assert(middle > 0 && middle < saved, 'Scroll to top has a visible native easing phase');
    await page.waitForFunction(() => scrollY < 1);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'auto');
    await page.evaluate(() => scrollTo({ top: 900, behavior: 'instant' }));
    await page.waitForFunction(() => document.querySelector('button[aria-label="Вгору"]')?.getAttribute('aria-hidden') === 'false');
    assert.equal(await page.locator('button[aria-label="Вгору"]').evaluate(button => { button.click(); return scrollY; }), 0, 'Reduced motion scrolls immediately');

    await page.goto(origin + '/katalog', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-consent-hydrated'));
    await page.evaluate(async () => { await window.__partsonCssReady; await document.fonts.ready; });
    await page.evaluate(() => scrollTo({ top: 900, behavior: 'instant' }));
    await page.waitForTimeout(250);
    const catalogPosition = await page.evaluate(() => scrollY);
    await page.locator('a[href="/inform/delivery"]').first().evaluate(link => link.click());
    await page.waitForURL('**/inform/delivery');
    await page.goBack();
    await page.waitForURL('**/katalog');
    await page.waitForTimeout(650);
    assert(Math.abs(await page.evaluate(() => scrollY) - catalogPosition) < 3, 'Back to the catalog retains the browsing position');
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}px: fresh navigation, reading/catalog Back positions, native smooth top, reduced motion and preserved document`);
    await context.close();
  }
} finally { await browser.close(); }
