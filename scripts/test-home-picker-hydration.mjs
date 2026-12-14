import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "./test-browser.mjs";

const origin = process.env.TEST_ORIGIN;
assert(origin, "Set TEST_ORIGIN to a local production preview.");
const browser = await chromium.launch({ channel: "chrome", headless: true });
await mkdir("output/tbt/screenshots", { recursive: true });
try {
  const plain = await browser.newContext({ javaScriptEnabled: false });
  const html = await plain.newPage();
  await html.goto(origin);
  for (const kind of ["auto", "product", "brands"]) {
    assert(await html.locator(`.home-slot-${kind} a`).first().isVisible(), `${kind}: directory navigation works without JavaScript`);
  }
  assert(await html.locator('.home-picker-tile').count() > 0, 'Real picker tiles are included in the streamed server HTML');
  await plain.close();

  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error" && /hydration|hydrated|server rendered/i.test(message.text())) errors.push(message.text());
    });
    await page.goto(origin, { waitUntil: "networkidle" });
    assert.equal(await page.locator("[data-home-hydrated]").count(), 0, "Distant pickers retain server HTML without initialization");
    assert.equal(await page.locator(".home-section-stage .home-backdrop").count(), 0,
      "Distant pickers must not mount their decorative artwork before hydration");
    assert.deepEqual(await page.evaluate(() => performance.getEntriesByType("resource")
      .filter(entry => entry.name.includes("/Parts/cutout/")).map(entry => entry.name)), [],
      "Product backdrop files stay out of the initial transfer");
    const initialStyles = await page.locator('link[rel="stylesheet"]').evaluateAll(links => links.map(link => link.href));
    assert(initialStyles.some(href => /\/styles\/home\./.test(href)), "Homepage uses its smaller complete stylesheet");
    assert(!initialStyles.some(href => /\/styles\/site\./.test(href)), "Initial homepage does not fetch other route styles");
    await page.screenshot({ path: `output/tbt/screenshots/hero-${width}.png` });

    // A click before a lazy chunk arrives must be replayed once, not lost.
    await page.route("**/_next/static/chunks/*.js", async route => {
      await new Promise(resolve => setTimeout(resolve, 250));
      await route.continue().catch(() => {});
    });
    await page.locator(".home-slot-auto").evaluate(section => {
      const button = section.querySelector('button[aria-label="Наступна сторінка"]');
      section.scrollIntoView();
      button.focus();
      button.click();
    });
    const auto = page.locator(".home-slot-auto");
    await auto.locator('.section-pagination[aria-label^="Сторінка 2 з"]').waitFor();
    await auto.locator(".home-backdrop .auto-logos-mark").first().waitFor({ state: "attached" });
    await auto.getByRole("button", { name: "Пошук марки", exact: true }).click();
    await auto.getByRole("textbox", { name: "Пошук марки", exact: true }).waitFor();
    await auto.getByRole("textbox", { name: "Пошук марки", exact: true }).fill("BMW");
    await auto.getByRole("button", { name: "Обрати BMW", exact: true }).waitFor();
    await page.unroute("**/_next/static/chunks/*.js");

    const product = page.locator(".home-slot-product");
    await product.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector(".home-slot-product")?.hasAttribute("data-home-hydrated"));
    await product.screenshot({ path: `output/tbt/screenshots/categories-${width}.png` });
    // Leave the homepage and return: old gate promises must not strand it.
    await product.locator('a[href="/groups"]').first().click();
    await page.waitForURL("**/groups");
    await page.locator('link[rel="stylesheet"][href*="/styles/site."]').waitFor({ state: "attached" });
    await page.waitForFunction(() => [...document.styleSheets].some(sheet => sheet.href?.includes("/styles/site.")));
    await page.goBack();
    await page.waitForURL(origin + "/");
    const brands = page.locator(".home-slot-brands");
    await brands.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector(".home-slot-brands")?.hasAttribute("data-home-hydrated"));
    await brands.getByRole("button", { name: "Пошук виробника", exact: true }).click();
    await brands.getByRole("textbox").first().fill("Bosch");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}px: SSR, deferred hydration, early click replay, search, route CSS and back navigation`);
    await context.close();
  }
} finally { await browser.close(); }
