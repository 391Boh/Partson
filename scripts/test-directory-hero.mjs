import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build, stop } from 'esbuild';
import { buildCriticalCss } from './build-critical-css.mjs';
const { chromium } = await import(process.argv[2] || './test-browser.mjs');
const require = createRequire(import.meta.url);
const css = readFileSync('public/styles/dev-site.css', 'utf8');
assert(buildCriticalCss(css, 'directory').css.includes('.directory-loading-list'));
const fixture = await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React,{useState} from 'react';import{createRoot}from'react-dom/client';
    import Hero from './app/components/CatalogHubHero';
    import Bar from './app/components/DirectoryControlBarClient';
    import Loading from './app/components/CatalogDirectoryLoading';
    import{CarFront}from'lucide-react';
    const names={auto:'Підбір автозапчастин за маркою і моделлю авто',groups:'Категорії автозапчастин',manufacturers:'Виробники автозапчастин'};
    const items=Array.from({length:32},(_,i)=>({key:String(i),href:'/auto/test-'+i,label:'Марка '+i,logo:true,
      image:'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="30" height="30"/%3E'}));
    function App(){const[current,setCurrent]=useState('auto');window.navigateDirectory=next=>{history.pushState({},'', '/'+next);setCurrent(next)};
      return <main className="site-main"><Bar section={current} items={location.search.includes('loading')?[]:items}/>{location.search.includes('loading')?<Loading current={current}/>:<div className="catalog-directory-page"><div className="catalog-hub-stage"><Hero current={current} title={names[current]} description="Оберіть розділ, знайдіть потрібні товари та перевірте сумісність перед замовленням." badge="" icon={CarFront}/></div></div>}</main>;
    }createRoot(document.getElementById('root')).render(<App/>);
  ` }, bundle: true, write: false, platform: 'browser', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'browser-adapters', setup(b) {
    b.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'react-adapter' }));
    b.onLoad({ filter: /.*/, namespace: 'react-adapter' }, () => ({
      resolveDir: process.cwd(),
      // Next supplies its React canary ViewTransition. This offline fixture
      // checks geometry; native transitions are exercised by page-navigation.
      contents: `export * from ${JSON.stringify(require.resolve('react'))};import React from ${JSON.stringify(require.resolve('react'))};export default React;export const ViewTransition=({children})=>children;`,
    }));
    b.onResolve({ filter: /^next\/(navigation|link|image)$/ }, args => ({ path: args.path, namespace: 'next-adapter' }));
    b.onLoad({ filter: /.*/, namespace: 'next-adapter' }, ({ path }) => ({
      loader: 'tsx', resolveDir: process.cwd(), contents: path === 'next/navigation'
        ? 'export const usePathname=()=>location.pathname;'
        : path === 'next/image'
          ? 'import React from "react";export default function Image({fill,priority,unoptimized,quality,...props}){return <img {...props}/>;}'
          : 'import React from "react";export default function Link({href,prefetch,transitionTypes,onClick,...props}){return <a {...props} href={href} onClick={e=>{onClick?.(e);if(!e.defaultPrevented&&href.startsWith("/")){e.preventDefault();window.navigateDirectory(href.slice(1));}}}/>;}',
    }));
  } }],
});
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [320, 390, 768, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width < 768 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('http://directory.test/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bundle.js') return route.fulfill({ contentType: 'text/javascript', body: fixture.outputFiles[0].text });
      if (path === '/style.css') return route.fulfill({ contentType: 'text/css', body: css });
      if (path.startsWith('/fonts/') || path.startsWith('/images/')) return route.fulfill({ path: 'public' + path });
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="root"></div><script src="/bundle.js"></script></html>' });
    });
    await page.goto('http://directory.test/auto');
    for (const [section, label] of [['auto', 'Авто'], ['groups', 'Категорії'], ['manufacturers', 'Виробники']]) {
      const link = page.locator('.dir-bar__section').filter({ hasText: label });
      if (section !== 'auto') await link.click();
      await page.locator('h1').waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('main').count(), 1);
      assert.equal(await page.locator('main main').count(), 0);
      assert.equal(await page.locator('h1').count(), 1);
      assert.equal(await link.getAttribute('aria-current'), 'page');
      const geometry = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
        targets: [...document.querySelectorAll('.dir-bar__section')].map(el => ({ height: el.getBoundingClientRect().height, fits: el.scrollWidth <= el.clientWidth + 1 })),
        mask: getComputedStyle(document.querySelector('.directory-hero-photo')).maskImage,
      }));
      assert.equal(geometry.overflow, false, `${width}px ${section}`);
      assert(geometry.targets.every(target => target.height >= 44 && target.fits));
      assert(geometry.mask.includes('linear-gradient'));
      await page.keyboard.press('Tab');
      await link.focus();
      assert.equal(await link.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await page.locator('.dir-bar__section').first().evaluate(el => getComputedStyle(el).transitionDuration), '0s');
    const bar = page.getByRole('navigation', { name: 'Навігація каталогом' });
    assert.equal(await bar.locator('.dir-bar__sections').getByRole('link').count(), 3);
    const all = bar.getByRole('link', { name: 'Усі бренди' });
    const initial = await all.boundingBox();
    const rail = bar.locator('.dir-bar__rail');
    await bar.getByRole('button', { name: 'Прокрутити праворуч' }).click();
    assert(await rail.evaluate(el => el.scrollLeft > 0));
    assert.deepEqual(await all.boundingBox(), initial);
    const first = rail.getByRole('link').first();
    await first.focus();
    await page.keyboard.press('End');
    await page.waitForSelector('.dir-bar__step:last-child:disabled');
    assert(await rail.getByRole('link').last().evaluate(el => el === document.activeElement));
    await page.keyboard.press('Home');
    await page.waitForSelector('.dir-bar__step:first-of-type:disabled');
    assert(await first.evaluate(el => el === document.activeElement));
    await page.keyboard.press('ArrowRight');
    assert(await rail.getByRole('link').nth(1).evaluate(el => el === document.activeElement));
    await page.goto('http://directory.test/auto?loading');
    await page.locator('[aria-busy="true"]').waitFor();
    assert.equal(await page.locator('main').count(), 1, 'The loading boundary keeps a single main landmark');
    assert.equal(await page.getByRole('status').textContent(), 'Завантаження автомобілів');
    assert.equal(await page.locator('.dir-bar__section').count(), 3, 'Shared navigation remains usable during loading');
    assert.deepEqual(errors, []);
    console.log(`PASS directory hero ${width}px: shared control bar, three sections, focus, targets, mask, reduced motion and one main during loading`);
    await page.close();
  }
} finally { await browser.close(); stop(); }
