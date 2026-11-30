import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { build, stop } from 'esbuild';
import { chromium } from './test-browser.mjs';

const bundle = await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';import{createRoot}from'react-dom/client';
    import Guard from './app/components/ScrollPerformanceGuard';
    createRoot(document.getElementById('root')).render(<Guard/>);
  ` },
  bundle: true, write: false, platform: 'browser', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'homepage-route', setup(builder) {
    builder.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'route', namespace: 'route' }));
    builder.onLoad({ filter: /.*/, namespace: 'route' }, () => ({ contents: 'export const usePathname=()=>"/";' }));
  } }],
});
const server = http.createServer((request, response) => {
  if (request.url === '/bundle.js') { response.setHeader('content-type', 'text/javascript'); response.end(bundle.outputFiles[0].contents); return; }
  if (request.url === '/style.css') { response.setHeader('content-type', 'text/css'); response.end(readFileSync('public/styles/dev-site.css')); return; }
  response.setHeader('content-type', 'text/html');
  response.end(`<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><style>body{margin:0}.fixture{height:900px}.home-backdrop{height:100px}.tovar-part{width:50px;height:50px;background:#b4d7dc}</style><div id="root"></div><main class="home-static"><section class="home-section-stage fixture"><div class="home-glow-section home-glow-section-sky home-picker-section group/selector"><div class="home-picker-atmosphere"></div><div class="home-backdrop"><div class="tovar-part"></div></div><button>Відкрити групу</button></div></section></main><div style="height:1800px"></div><script src="/bundle.js"></script></html>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => {
    window.scheduledFrames = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => { window.scheduledFrames++; return raf(callback); };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForTimeout(100);
  const measure = () => page.evaluate(() => {
    const photo = getComputedStyle(document.querySelector('.tovar-part'));
    const light = getComputedStyle(document.querySelector('.home-picker-atmosphere'), '::after');
    const section = getComputedStyle(document.querySelector('.home-glow-section'));
    return { filter: photo.filter, photoTransition: photo.transitionDuration, position: light.backgroundPosition, lightTransition: light.transitionDuration, opacity: light.opacity, shadow: section.boxShadow };
  });
  await page.getByRole('button', { name: 'Відкрити групу' }).hover();
  const before = await measure();
  assert.equal(before.filter, 'none');
  assert.equal(before.photoTransition, '0s');
  assert.equal(before.lightTransition, '0s');
  await page.evaluate(() => { document.documentElement.classList.add('is-scrolling'); window.dispatchEvent(new Event('scroll')); });
  const during = await measure();
  await page.evaluate(() => document.documentElement.classList.remove('is-scrolling'));
  const after = await measure();
  assert.deepEqual(during, before, 'Scrolling must not blur photos, move gradients or restart whole-section shadows');
  assert.deepEqual(after, before, 'Scroll end must not restart a large paint transition');
  assert.equal(await page.evaluate(() => window.scheduledFrames), 0, 'Homepage guard does not start a frame-sampling loop');
  await page.getByRole('button', { name: 'Відкрити групу' }).click();
  assert(await page.getByRole('button', { name: 'Відкрити групу' }).isEnabled(), 'Controls keep pointer access');
  console.log('PASS homepage scrolling: stable section lighting, no animated backdrop filters, no GPU frame sampler, controls remain usable.');
} finally {
  await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); stop();
}
