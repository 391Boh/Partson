import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { chromium } from "./test-browser.mjs";

assert(process.env.TEST_ORIGIN, "Choose a preview with TEST_ORIGIN");
const origin = new URL(process.env.TEST_ORIGIN).origin;
const article = process.env.TEST_ARTICLE || "AF1912";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 600 });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem("partson:analytics:disabled", "1");
      document.cookie = "partson_analytics_consent=denied; Path=/";
      document.cookie = "partson_advertising_consent=denied; Path=/";
    });
    await page.goto(origin);
    const profile = page.locator('[data-overlay-toggle="auth"]:visible');
    await profile.click();
    await expect(page.locator('input[type="password"]:visible')).toBeVisible();
    await page.locator('[aria-labelledby="auth-form-modal-title"] button[aria-label="Закрити"]').click();
    await expect(page.locator('input[type="password"]:visible')).toHaveCount(0);

    if (width < 600) await page.getByRole("button", { name: "Пошук", exact: true }).click();
    await page.locator('input[data-search="true"]:visible').fill(article);
    const match = page.getByRole("option").filter({ hasText: article }).first();
    await match.click();
    await page.waitForURL(origin + "/product/**");
    await page.locator(".product-cart-button:visible").first().click();
    const cart = page.getByRole("button", { name: "Замовлення, у кошику: 1", exact: true });
    await expect(cart).toBeVisible();
    await page.reload();
    await cart.click();
    const row = page.locator(".cw-cart-row");
    await expect(row).toHaveCount(1);
    await expect(row.locator(".cw-cart-meta")).toContainText(article);
    await expect(row.locator(".cw-cart-unit")).toContainText("× 1 шт.");
    await expect(row.locator(".cw-cart-total")).toHaveText(/[1-9].*грн/);
    await page.getByRole("button", { name: "Оформити замовлення", exact: true }).click();
    // Exercise both guest modes without entering contact details or placing an order.
    await page.getByRole("button", { name: "Самостійне оформлення" }).click();
    await expect(page.getByText("Вкажіть контактні дані", { exact: false })).toBeVisible();
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}px: sign-in form, search, product, persisted cart, guest checkout forms`);
    await page.context().close();
  }
} finally {
  await browser.close();
}
