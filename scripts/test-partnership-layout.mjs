import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { build, stop } from "esbuild";
const { chromium } = await import(process.argv[2] || "./test-browser.mjs");
const bundle = await build({
  stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
    import React from 'react';import{createRoot}from'react-dom/client';
    import Cta from './app/partnership/PartnershipCtaClient';
    import Delivery from './app/partnership/PartnershipDeliveryClient';
    createRoot(document.getElementById('root')).render(location.search === "?delivery" ? <Delivery/> : <main className="partner-page"><div className="partner-hero-actions"><Cta/><a className="partner-how-link">Як це працює</a></div><p id="following">Наступний блок</p></main>);
  ` },
  bundle: true, write: false, platform: "browser", jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [{ name: "controlled-auth", setup(builder) {
    const mocks = {
      "next/link": "import React from 'react';export default props=><a {...props}/>;",
      "next/image": "import React from 'react';export default props=><img {...props}/>;",
      "app/lib/firebase-auth-state": "import{useState}from'react';export function useFirebaseAuthState(){const[state,setState]=useState({ready:false,user:null});window.setAuth=setState;return state;}",
      "app/lib/user-profile-store": `
        export function subscribeUserProfile(uid,next,error){
          window.profileReads = (window.profileReads || 0) + 1;
          window.publishProfile = next;
          if (window.profileReads === 1) error(new Error('Offline'));
          else next(null);
          return () => { window.publishProfile = null; };
        }`,
      "app/lib/firebase-firestore": "export const db={};",
      "firebase/firestore": `
        export const doc = (_,collection,uid) => uid;
        export async function setDoc(uid,data,options){
          window.saved = {uid,data,options};
          window.publishProfile(data);
        }`,
    };
    builder.onResolve({ filter: /.*/ }, args => Object.hasOwn(mocks,args.path) ? { path: args.path, namespace: "mock" } : undefined);
    builder.onLoad({ filter: /.*/, namespace: "mock" }, ({ path }) => ({ loader: "tsx", resolveDir: process.cwd(), contents: mocks[path] }));
  } }],
});
const server = http.createServer((request, response) => {
  if (request.url === "/bundle.js") { response.setHeader("content-type", "text/javascript"); response.end(bundle.outputFiles[0].contents); return; }
  if (request.url === "/style.css") { response.setHeader("content-type", "text/css"); response.end(readFileSync("public/styles/dev-site.css")); return; }
  response.setHeader("content-type", "text/html");
  response.end('<!doctype html><html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="root"></div><script src="/bundle.js"></script></html>');
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const width of [320, 390, 640, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const register = page.getByRole("button", { name: "Зареєструватись", exact: true });
    await register.waitFor();
    assert(await register.isDisabled(), "Pending auth keeps the full controls reserved");
    const geometry = () => page.evaluate(() => ({ top: document.querySelector("#following").getBoundingClientRect().top, frame: document.querySelector(".partner-cta-frame").getBoundingClientRect().height }));
    const initial = await geometry();
    for (const user of [null, { uid: "partner" }, null]) {
      await page.evaluate(user => window.setAuth({ ready: true, user }), user);
      await page.waitForTimeout(100);
      assert.deepEqual(await geometry(), initial, `${width}px: auth restoration keeps following content in place`);
      if (user) {
        assert(await page.getByRole("link", { name: "Перейти до каталогу", exact: true }).isVisible());
        assert.equal(await page.getByRole("button").count(), 0, "Hidden guest actions stay out of the accessibility tree");
      } else assert(await register.isEnabled());
    }
    await page.evaluate(() => { window.authEvents = []; addEventListener("openAuthModal", event => window.authEvents.push(event.detail.initialMode)); });
    await register.click();
    await page.getByRole("button", { name: "Увійти", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.authEvents), ["register", "login"]);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.close();
  }
  console.log("PASS partnership CTA: pending, guest, restored member and logout keep identical geometry at four widths; both auth actions work.");

  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let warehouseCalls = 0;
  await page.route("**/api/novaposhta", route => {
    const { calledMethod } = route.request().postDataJSON();
    if (calledMethod === "getWarehouses" && ++warehouseCalls === 1) return route.abort();
    const data = calledMethod === "getCities"
      ? [{ Description: "Львів", Ref: "city" }]
      : [{ Description: "Відділення №1", Ref: "warehouse" }];
    return route.fulfill({ json: { data } });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/?delivery`);
  await page.waitForFunction(() => !!window.setAuth);
  await page.evaluate(() => window.setAuth({ ready: true, user: null }));
  await page.locator("#root:empty").waitFor({ state: "attached" });
  assert.equal(await page.evaluate(() => window.profileReads), undefined);
  await page.evaluate(() => window.setAuth({ ready: true, user: { uid: "first" } }));
  const click = name => page.getByRole("button", { name, exact: true }).click();
  await click("Спробувати ще раз");
  await click("Налаштувати");
  await page.getByRole("button", { name: /Нова Пошта/ }).click();
  await page.getByPlaceholder("Введіть місто...").fill("Льв");
  await click("Львів");
  await click("Спробувати ще раз");
  await page.getByPlaceholder("Номер або адреса відділення...").fill("1");
  await click("Відділення №1");
  await click("Зберегти");
  await page.getByText("Збережено!").waitFor();
  const saved = await page.evaluate(() => window.saved);
  assert.equal(saved.uid, "first");
  assert.equal(saved.data.deliveryWarehouse.Ref, "warehouse");
  assert.equal(saved.options.merge, true);
  await page.evaluate(() => window.setAuth({ ready: true, user: { uid: "second" } }));
  await page.getByRole("button", { name: "Налаштувати" }).waitFor();
  assert.equal(await page.getByText("Відділення №1").count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
  console.log("PASS delivery: guest, account switch, profile and warehouse recovery, saved selection");
} finally {
  await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); stop();
}
