// Browser regression for the catalog «Детальніше» / «Повернути картку» buttons.
// Real app state (useCatalogData.handleFlip), real mouse wheel + click at the
// bottom-right of the viewport where the floating dock and consent banner sit.
// Run against a dev/preview server: TEST_ORIGIN=http://127.0.0.1:3210 node scripts/test-catalog-details-click.mjs
import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || process.argv[2] || "playwright");
const base = process.env.TEST_ORIGIN || "http://localhost:3000";
const FRONT = ".catalog-card-face-front";
const DETAILS = `${FRONT} button[aria-label="Детальніше"]`;
const count = 48;

async function mockCatalog(page) {
  await page.route("**/api/catalog-page", async (route) => {
    const body = route.request().postDataJSON() || {};
    const start = Number(body.cursor) || ((body.page || 1) - 1) * (body.limit || 24);
    const end = Math.min(count, start + (body.limit || 24));
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({
      items: Array.from({ length: end - start }, (_, i) => ({
        code: `FLIP-${String(start + i + 1).padStart(4, "0")}`, article: `FLIP${start + i + 1}`,
        name: `Тест перевороту картки ${start + i + 1}`, producer: "TEST", quantity: 3, priceEuro: 10, hasPhoto: false,
      })),
      totalCount: count, hasMore: end < count, nextCursor: end < count ? String(end) : "",
    }) });
  });
}

async function open(page) {
  for (let attempt = 1; ; attempt++) {
    try {
      await page.goto(`${base}/katalog?search=details-click-regression&reset=search`, { waitUntil: "domcontentloaded", timeout: 120_000 });
      await page.locator(DETAILS).first().waitFor({ state: "visible", timeout: 120_000 });
      return;
    } catch (e) { if (attempt >= 3) throw e; }
  }
}

const rowsOf = (page) => page.locator(DETAILS).evaluateAll((buttons) => {
  const rows = [];
  buttons.forEach((b, i) => {
    const r = b.getBoundingClientRect();
    if (!rows.length || Math.abs(r.top - rows.at(-1).top) > 10) rows.push({ top: r.top, idx: [] });
    rows.at(-1).idx.push(i);
  });
  return rows.map((r) => r.idx);
});

// Wheel-scroll (no scrollIntoView) until the button centre sits ~50px above the bottom edge.
async function wheelTo(page, locator, fromBottom = 50) {
  // The first row cannot reach the bottom of the viewport at scrollY=0.
  // Clamp the target and wait only when the wheel can actually move the page.
  const { delta, target } = await locator.evaluate((button, inset) => {
    const rect = button.getBoundingClientRect();
    const max = Math.max(0, document.scrollingElement.scrollHeight - innerHeight);
    const goal = scrollY + rect.top + rect.height / 2 - (innerHeight - inset);
    const target = Math.min(max, Math.max(0, goal));
    return { delta: target - scrollY, target };
  }, fromBottom);
  if (Math.abs(delta) >= 12) {
    await page.mouse.move(200, 200);
    await page.mouse.wheel(0, delta);
    await page.waitForFunction((y) => Math.abs(scrollY - y) < 12, target, { timeout: 3000 });
  }
  const box = await locator.boundingBox();
  assert.ok(box, "button must stay mounted while scrolling");
  return box;
}

async function flipAndBack(page, index, label) {
  const button = page.locator(DETAILS).nth(index);
  const card = button.locator("xpath=ancestor::article[1]");
  const bb = await wheelTo(page, button);
  const urlBefore = new URL(page.url()).pathname;
  const x = bb.x + bb.width / 2, y = bb.y + bb.height / 2;
  const top = await page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px, py);
    const hit = el && el.closest("button,a,[role=button],aside,.site-floating-actions");
    return hit ? hit.getAttribute("aria-label") || hit.className.toString().slice(0, 60) : el && el.tagName;
  }, [x, y]);
  assert.equal(top, "Детальніше", `${label}: «Детальніше» must be the top element at its centre, got ${top}`);
  assert.ok(bb.width >= 44 && bb.height >= 44, `${label}: touch target ${bb.width}x${bb.height}`);
  await page.mouse.move(x, y, { steps: 3 });
  await page.mouse.click(x, y);
  await page.waitForFunction((el) => el.getAttribute("aria-hidden") === "true", await card.locator(FRONT).elementHandle(), { timeout: 4000 });
  const back = card.getByRole("button", { name: "Повернути картку" });
  await back.waitFor({ state: "visible", timeout: 4000 });
  const rb = await back.boundingBox();
  await page.mouse.click(rb.x + rb.width / 2, rb.y + rb.height / 2);
  await page.waitForFunction((el) => el.getAttribute("aria-hidden") !== "true", await card.locator(FRONT).elementHandle(), { timeout: 4000 });
  assert.equal(new URL(page.url()).pathname, urlBefore, `${label}: flipping must not navigate (${page.url()})`);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const failures = [];
try {
  const only = process.env.DETAILS_WIDTHS?.split(",").map(Number);
  const sizes = [[1024, 1], [1280, 1], [1366, 1], [1440, 1], [1536, 1], [1920, 1], [1024, 1.25], [1366, 1.25]];
  for (const [width, scale] of sizes.filter(([w]) => !only || only.includes(w))) {
    const ctx = await browser.newContext({ viewport: { width: Math.round(width / scale), height: Math.round(800 / scale) }, deviceScaleFactor: scale });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await mockCatalog(page);
    await open(page);
    const label = `${width}px@${scale * 100}%`;
    try {
      // Consent banner: its own choice works and closes it.
      const necessary = page.getByRole("button", { name: "Лише необхідні" });
      if (await necessary.count()) {
        await necessary.click();
        await page.locator(".analytics-consent-banner").waitFor({ state: "hidden", timeout: 4000 });
      }
      // Dock first, from a clean state: scroll down until «Вгору» shows, use it.
      await page.mouse.move(200, 300);
      await page.mouse.wheel(0, 1600);
      const up = page.getByRole("button", { name: "Вгору" });
      await up.waitFor({ state: "visible", timeout: 5000 });
      await page.waitForFunction(() => scrollY > 0, null, { timeout: 5000 });
      await up.click();
      await page.waitForFunction(() => scrollY === 0, null, { timeout: 5000 });
      const cartBefore = await page.evaluate(() => localStorage.getItem("cart") || "");
      const rows = await rowsOf(page);
      assert.ok(rows.length >= 3, `${label}: at least three rows`);
      for (const r of [0, 1, 2]) for (const i of rows[r]) await flipAndBack(page, i, `${label} row ${r + 1} item ${i}`);
      await page.waitForURL(url => !url.searchParams.has("reset"), { timeout: 8000 });
      assert.ok(await page.evaluate(() => scrollY > 0), `${label}: URL cleanup must keep the third row visible`);
      assert.equal(await page.evaluate(() => localStorage.getItem("cart") || ""), cartBefore, `${label}: flipping must not add to cart`);

      // Keyboard: Enter flips, Space returns.
      const first = page.locator(DETAILS).first();
      const card = first.locator("xpath=ancestor::article[1]");
      await first.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction((el) => el.getAttribute("aria-hidden") === "true", await card.locator(FRONT).elementHandle(), { timeout: 4000 });
      await card.getByRole("button", { name: "Повернути картку" }).focus();
      await page.keyboard.press("Space");
      await page.waitForFunction((el) => el.getAttribute("aria-hidden") !== "true", await card.locator(FRONT).elementHandle(), { timeout: 4000 });

      // Floating dock: transparent parts never take the pointer; real buttons do.
      const dock = await page.locator(".site-floating-actions").boundingBox();
      const passThrough = await page.evaluate(({ x, y }) => !document.elementFromPoint(x, y)?.closest(".site-floating-rail"), { x: dock.x + 2, y: dock.y + 2 });
      const chat = page.getByRole("button", { name: "Відкрити чат" });
      await chat.click();
      await chat.waitFor({ state: "detached", timeout: 8000 });
      assert.equal(await chat.count(), 0, `${label}: chat button opens the chat`);
      assert.ok(passThrough || dock.width <= 60, `${label}: dock shell corner passes clicks through`);
      assert.deepEqual(errors, [], `${label}: page errors`);
      console.log(`ok ${label}: ${rows.slice(0, 3).flat().length} cards flipped and returned`);
    } catch (e) {
      console.error(label, e.stack);
      failures.push(`${label}: ${e.message.split("\n").slice(0, 8).join(" | ")}`);
      await page.screenshot({ path: `test-results-details-${width}-${scale}.png` }).catch(() => {});
    }
    await ctx.close();
  }

  // Mobile: two-column grid, the details action stays reachable.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await mockCatalog(page);
  await open(page);
  const necessary = page.getByRole("button", { name: "Лише необхідні" });
  if (await necessary.count()) await necessary.tap();
  try {
    const rows = await rowsOf(page);
    for (const r of [0, 1, 2]) {
      const i = rows[r].at(-1);
      const button = page.locator(DETAILS).nth(i);
      await button.scrollIntoViewIfNeeded();
      const card = button.locator("xpath=ancestor::article[1]");
      await button.tap();
      await page.waitForFunction((el) => el.getAttribute("aria-hidden") === "true", await card.locator(FRONT).elementHandle(), { timeout: 4000 });
      await card.getByRole("button", { name: "Повернути картку" }).tap();
      await page.waitForFunction((el) => el.getAttribute("aria-hidden") !== "true", await card.locator(FRONT).elementHandle(), { timeout: 4000 });
    }
    console.log("ok 390px mobile");
  } catch (e) { failures.push(`390px: ${e.message.split("\n")[0]}`); }
  await ctx.close();
} finally {
  await browser.close();
}
assert.deepEqual(failures, [], failures.join("\n"));
console.log("catalog details click: all passed");
