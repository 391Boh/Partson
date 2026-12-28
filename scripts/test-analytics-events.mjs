import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// GA4 / Meta pixel event plumbing: one add_to_cart per real cart add, Meta
// mirrors of search/lead/contact without personal data, sanitised locations.

const transpile = (path) => ts.transpileModule(readFileSync(path, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function load(path, context, modules = {}) {
  const loaded = { exports: {} };
  vm.runInNewContext(transpile(path), {
    module: loaded, exports: loaded.exports, URL, Math, Number, Date, console,
    process: { env: { NODE_ENV: 'production', NEXT_PUBLIC_GOOGLE_TAG_MANAGER_ID: 'GTM-TEST1', NEXT_PUBLIC_GA_MEASUREMENT_ID: 'G-TEST1' } },
    require: (name) => modules[name] ?? {},
    ...context,
  });
  return loaded.exports;
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const storage = () => { const values = new Map(); return { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: (k) => values.delete(k) }; };

// --- cart events ------------------------------------------------------------
const cart = load('app/lib/cart-analytics.ts', {});
const added = cart.buildCartQuantityEvent({ code: 'A1', article: 'KL 9', name: 'Фільтр', producer: 'MAHLE', price: 412.5, category: 'ТО' }, 2);
assert.equal(added.name, 'add_to_cart');
assert.equal(added.ecommerce.currency, 'UAH');
assert.equal(added.ecommerce.value, 825);
assert.deepEqual(plain(added.ecommerce.items[0]), { item_id: 'A1', item_name: 'Фільтр', item_brand: 'MAHLE', item_category: 'ТО', item_variant: 'KL 9', price: 412.5, quantity: 2 });
assert.equal(cart.buildCartQuantityEvent({ code: 'A1', name: 'x', price: 10 }, -3).name, 'remove_from_cart');
assert.equal(cart.buildCartQuantityEvent({ code: 'A1', name: 'x', price: 10 }, 0), null, 'zero units are not an event');
assert.equal(cart.buildCartQuantityEvent({ code: 'A1', name: 'x', price: Number.NaN }, 1), null, 'no price, no add_to_cart');

// add_to_cart has exactly one source: CartContext.addToCart.
for (const file of ['app/components/ProductCard.tsx', 'app/components/ProductPageActions.tsx', 'app/components/ProductListRow.tsx', 'app/components/GroupCatalogCards.tsx', 'app/components/catalog/useCatalogData.ts']) {
  assert.ok(!/["']add_to_cart["']/.test(readFileSync(file, 'utf8')), `${file} must not push its own add_to_cart`);
}
const cartContext = readFileSync('app/context/CartContext.tsx', 'utf8');
const addToCartBody = cartContext.slice(cartContext.indexOf('const addToCart = useCallback'), cartContext.indexOf('const adjustCartQuantity'));
assert.match(addToCartBody, /trackQuantityChange\(item, item\.quantity\)/, 'addToCart reports the add');
assert.ok(addToCartBody.indexOf('trackQuantityChange') > addToCartBody.indexOf('});'), 'tracking runs outside the state updater (no Strict Mode double fire)');

// Contacts modal phone link reports itself once (opts out of delegated tracking).
const contact = readFileSync('app/components/Contact.tsx', 'utf8');
const telLink = contact.slice(contact.indexOf('href={`tel:+'), contact.indexOf('{c.phone}\n', contact.indexOf('href={`tel:+')));
assert.match(telLink, /data-analytics-contact="manual"/);
assert.doesNotMatch(contact, /contact_method: "call"/, 'phone clicks use contact_method=phone everywhere');

// --- Meta pixel mirrors ------------------------------------------------------
function makeWindow() {
  const calls = [];
  const window = { localStorage: storage(), sessionStorage: storage(), dataLayer: [], __PARTSON_ANALYTICS_MODE__: 'gtm' };
  window.gtag = (...args) => window.dataLayer.push(args);
  window.fbq = (...args) => calls.push(args);
  return { window, calls };
}
const { window, calls } = makeWindow();
const document = { createElement: () => ({}), head: { appendChild() {} } };
const pixel = load('app/lib/meta-pixel.ts', { window, document });
pixel.setMetaPixelConsent(true);
calls.length = 0;
const gtm = load('app/lib/gtm.ts', { window }, { 'app/lib/meta-pixel': pixel });

gtm.pushAnalyticsEvent('search', { search_term: 'колодки', search_filter: 'all' });
assert.deepEqual(plain(calls.at(-1)), ['track', 'Search', { search_string: 'колодки' }]);
assert.equal(gtm.sanitizeAnalyticsSearchTerm('WVWZZZ1KZ6W000001'), null, 'a VIN is never a search_term');
assert.equal(gtm.sanitizeAnalyticsSearchTerm('063 421 18 51'), null, 'a phone is never a search_term');

calls.length = 0;
assert.equal(gtm.pushGenerateLeadEvent({ lead_source: 'vin_request', lead_type: 'vin_selection' }), true);
assert.equal(calls.length, 1, 'one Meta Lead per confirmed lead');
assert.deepEqual(plain(calls[0]), ['track', 'Lead', { content_category: 'vin_selection' }]);
const leadHit = window.dataLayer.find((entry) => entry[0] === 'event' && entry[1] === 'generate_lead');
assert.equal(leadHit[2].send_to, 'G-TEST1');
assert.equal(window.dataLayer.filter((entry) => entry.event === 'generate_lead').length, 0, 'GTM mode sends generate_lead once (direct), not also as a dataLayer event');

calls.length = 0;
gtm.pushAnalyticsEvent('contact_click', { contact_method: 'phone', placement: 'header' });
gtm.pushAnalyticsEvent('contact_click', { contact_method: 'map', placement: 'footer' });
assert.deepEqual(plain(calls), [['track', 'Contact', { content_category: 'phone' }]], 'map clicks are not a Meta Contact');

for (const [name, params] of calls) assert.ok(!JSON.stringify(params ?? {}).match(/\d{9,}|@/), `${name} carries no phone/email`);

pixel.setMetaPixelConsent(false);
calls.length = 0;
gtm.pushAnalyticsEvent('search', { search_term: 'фільтр' });
assert.equal(calls.length, 0, 'no Meta events after advertising consent is withdrawn');

// --- gtag mode: later hits reuse the sanitised page_location ------------------
const direct = makeWindow();
direct.window.__PARTSON_ANALYTICS_MODE__ = 'gtag';
const gtag = load('app/lib/gtm.ts', { window: direct.window }, { 'app/lib/meta-pixel': pixel });
const safe = gtag.buildSafeAnalyticsLocation({ href: 'https://partson.shop/katalog?search=WVWZZZ1KZ6W000001&filter=all#x', origin: 'https://partson.shop', pathname: '/katalog' });
assert.equal(safe, 'https://partson.shop/katalog?filter=all');
gtag.pushPageView({ page_location: safe, page_path: '/katalog?filter=all', page_title: 'Каталог' });
const setCall = direct.window.dataLayer.find((entry) => entry[0] === 'set');
assert.deepEqual(plain(setCall[1]), { page_location: safe });

console.log('Analytics events passed: single add_to_cart source, UAH payloads, contact dedup, Meta Search/Lead/Contact without PII, sanitised page_location.');
