// Read-only local lab: native wheel and Chromium-emulated touch, CPU ×4.
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from './test-browser.mjs';
const origin = process.env.TEST_ORIGIN || 'http://localhost:3100';
const output = process.env.SCROLL_REPORT || 'output/scroll/metrics.json';
const paths = (process.env.SCROLL_PATHS || '/,/groups,/inform/delivery,/partnership').split(',');
const report = [];
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width < 768 });
    await context.addCookies(['partson_analytics_consent', 'partson_advertising_consent'].map(name => ({ name, value: 'denied', url: origin })));
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.addInitScript(() => {
      const getRect = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function () {
        if (window.scrollProbe?.active) {
          window.scrollProbe.reads++;
          const name = this.classList?.[0] || this.tagName;
          window.scrollProbe.nodes[name] = (window.scrollProbe.nodes[name] || 0) + 1;
        }
        return getRect.call(this);
      };
    });
    for (const path of paths) {
      const errors = [];
      const onError = error => errors.push(error.message);
      page.on('pageerror', onError);
      await page.goto(origin + path, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.locator('h1:visible').first().waitFor();
      await page.evaluate(async () => { await window.__partsonCssReady; await document.fonts.ready; });
      await page.waitForTimeout(700);
      await page.evaluate(() => {
        window.scrollTo({ top: 0, behavior: 'instant' });
        window.scrollProbe = { active: true, reads: 0, nodes: {}, frames: [], longTasks: [], previous: 0 };
        window.scrollObserver = new PerformanceObserver(list => {
          if (window.scrollProbe.active) window.scrollProbe.longTasks.push(...list.getEntries().map(e => e.duration));
        });
        window.scrollObserver.observe({ type: 'longtask' });
        const tick = time => {
          const p = window.scrollProbe;
          if (!p.active) return;
          if (p.previous) p.frames.push(time - p.previous);
          p.previous = time;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      if (width < 768) {
        await cdp.send('Input.synthesizeScrollGesture', { x: 195, y: 700, yDistance: -2500, speed: 1250, gestureSourceType: 'touch' });
      } else {
        await page.mouse.move(720, 650);
        for (let step = 0; step < 45; step++) {
          await page.mouse.wheel(0, 60);
          await page.waitForTimeout(20);
        }
      }
      await page.waitForTimeout(100);
      const result = await page.evaluate(() => {
        const p = window.scrollProbe;
        p.active = false;
        window.scrollObserver.disconnect();
        const times = p.frames.sort((a, b) => a - b);
        return { scrollY: Math.round(scrollY), reads: p.reads, nodes: p.nodes,
          frameP95Ms: Math.round(times[Math.floor(times.length * .95)] || 0),
          longestFrameMs: Math.round(times.at(-1) || 0), longTasks: p.longTasks.map(Math.round),
          motionTargets: document.querySelectorAll('[data-page-motion]').length };
      });
      report.push({ width, path, ...result, errors });
      console.log(JSON.stringify(report.at(-1)));
      page.off('pageerror', onError);
    }
    await context.close();
  }
} finally {
  await mkdir(output.slice(0, output.lastIndexOf('/')), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2));
  await browser.close();
}
