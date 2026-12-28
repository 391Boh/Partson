import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import ts from 'typescript';

function load(file, mocks, extra = {}) {
  const exports = {};
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(source, { exports, URL, URLSearchParams, Request, Response, process, console, ...extra,
    require: name => { assert(name in mocks, `${file}: missing mock ${name}`); return mocks[name]; },
  });
  return exports;
}

const publicPrices = { resolvePublicProductPriceEuro: entry => entry.priceEuro };
const catalog = {
  toPriceUah: (price, rate) => Number.isFinite(price) && price > 0 ? Math.round(price * rate) : null,
  getSnapshotPriceLookup: () => ({}),
  fetchConfirmedEuroRate: async () => 50,
  fetchPriceEuroMapByLookupKeys: async () => { throw new Error('Unexpected price lookup'); },
};
const pricing = load('app/lib/merchant-feed-pricing.ts', {
  'server-only': {}, 'node:crypto': crypto, './catalog-server': catalog, './public-product-price': publicPrices,
});
const entries = Array.from({ length: 1600 }, (_, index) => ({
  code: `C-${String(index + 1).padStart(5, '0')}`, article: `ARTICLE-${index + 1}`,
  name: `Деталь ${index + 1}`, producer: 'TEST', priceEuro: 10, hasPhoto: true,
  quantity: index % 10 === 0 ? 0 : 1,
}));
entries.push({ code: 'NO-PHOTO', name: 'Без фото', priceEuro: 10, hasPhoto: false });
entries.push({ code: 'NO-PRICE', name: 'Без ціни', priceEuro: 0, hasPhoto: true });
entries[1].category = 'Гальмівна система';
entries[2].category = 'Інструмент';
entries[3].category = 'Аксесуари';
entries[20].category = 'Гальмівна система'; // no store stock: ordered from distributors
entries[4].category = 'Інструмент';
entries[4].group = 'Домкрати'; // VITOL: second level arrives as the group
entries[1].gtin = '4006381333931';
entries[2].gtin = '4006381333932';
entries[2].producer = 'NO BRAND';
entries[3].producer = '';
entries[3].article = '';
entries[4].article = entries[4].code;
const { productGtin, productBrand } = load('app/lib/product-identifiers.ts', {});
for (const gtin of ['96385074', '036000291452', '4006381333931', '10012345000017']) {
  assert.equal(productGtin(gtin), gtin);
}
assert.equal(productGtin('4006 3813-33931'), '4006381333931');
for (const value of ['00000000', '4006381333932', '2000000000008', '123', 'A036000291452', '-4006381333931', 4006381333931]) {
  assert.equal(productGtin(value), undefined);
}
for (const value of ['no_brand', 'PartsON', 'Без бренду', ' - ']) assert.equal(productBrand(value), undefined);
// A conflicting record in another source chunk must not advertise a
// different price/stock state at the first record's canonical URL.
entries.push({ ...entries[0], code: 'DUPLICATE', canonical: '/product/C-00001', priceEuro: 999, quantity: 10 });
const feed = load('app/lib/google-merchant-feed.ts', {
  'server-only': {}, 'app/lib/catalog-server': catalog,
  'app/lib/product-identifiers': load('app/lib/product-identifiers.ts', {}),
  'app/lib/product-image-variant-path': { buildProductPhotoPath: ({ code }) => `/product-image/${code}/photo/${code}.webp` },
  'app/lib/merchant-feed-images': load('app/lib/merchant-feed-images.ts', { './product-image-constants': load('app/lib/product-image-constants.ts', {}) }),
  'app/lib/product-sitemap': { getAllProductSitemapEntries: async () => entries },
  'app/lib/catalog-label-format': { fixCatalogSpelling: value => value, formatCatalogLabel: value => value },
  'app/lib/product-seo-copy': { buildFitmentSummary: () => '' },
  'app/lib/product-fitment-format': { splitProductFitmentLine: () => [] },
  'app/lib/product-url': { buildProductPath: entry => entry.code === 'DUPLICATE' ? '/product/C-00001' : `/product/${entry.code}`, buildVisibleProductName: value => value },
  'app/lib/firebase-admin': { getFirebaseAdminDb: () => ({ collectionGroup: () => ({ get: async () => ({ docs: [] }) }) }) },
  'app/lib/site-url': { getSiteUrl: () => 'https://partson.shop' },
  'app/lib/public-product-price': publicPrices, 'app/lib/merchant-feed-pricing': pricing,
  'app/lib/shipping-policy': load('app/lib/shipping-policy.ts', {}),
  // entries[0] has no store stock (quantity 0); the supplier can deliver it.
  'app/lib/offer-availability': load('app/lib/offer-availability.ts', {}),
  'app/lib/supplier-availability': { getSupplierAvailableCodes: async () => new Set([entries[0].code]) },
}, { process: { env: { MERCHANT_FEED_MAX_ITEMS: '1000', MERCHANT_FEED_ENABLE_PRICE_LOOKUP: '0' } } });

const capped = await feed.getGoogleMerchantFeedSnapshot();
const itemXml = (code) => capped.xml.split('<item>').find(chunk => chunk.includes(`<g:id>${code}</g:id>`)) || '';
assert.match(itemXml(entries[0].code), /<g:availability>in stock<\/g:availability>[\s\S]*<g:max_handling_time>3<\/g:max_handling_time>/, 'Supplier stock is sellable with the supplier handling time');
assert.match(itemXml(entries[10].code), /<g:availability>out of stock<\/g:availability>/, 'Other products without store stock stay out of stock');
assert.match(itemXml(entries[20].code), /<g:availability>backorder<\/g:availability>\s*<g:availability_date>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z<\/g:availability_date>/, 'Vehicle parts without store stock are backorder with a date');
assert.match(itemXml(entries[4].code), /<g:google_product_category>Vehicles &amp; Parts &gt; Vehicle Maintenance, Care &amp; Decor &gt; Vehicle Repair &amp; Specialty Tools<\/g:google_product_category>/, 'Tool subgroups get their own taxonomy');
assert(itemXml(entries[1].code).includes('<g:gtin>4006381333931</g:gtin>'));
assert(!itemXml(entries[2].code).includes('<g:gtin>'));
assert(!itemXml(entries[2].code).includes('<g:brand>'));
assert(itemXml(entries[2].code).includes('<g:custom_label_0>NO BRAND</g:custom_label_0>'));
assert(!itemXml(entries[3].code).includes('<g:brand>'));
assert(!itemXml(entries[3].code).includes('<g:mpn>'));
assert(!itemXml(entries[4].code).includes('<g:mpn>'));
// No brand (NO BRAND) means no brand + MPN pair: the item says so; a GTIN or brand + MPN keeps identifiers.
assert(itemXml(entries[2].code).includes('<g:identifier_exists>no</g:identifier_exists>'), 'Brandless items declare missing identifiers');
assert(!itemXml(entries[1].code).includes('<g:identifier_exists>'), 'A GTIN is an identifier');
assert(!capped.xml.split('<item>').some(chunk => chunk.includes('<g:brand>') && chunk.includes('<g:mpn>') && chunk.includes('<g:identifier_exists>')), 'Brand + MPN items never say identifier_exists=no');
assert(!itemXml(entries[10].code).includes('Доступно під замовлення'));
assert.equal(capped.itemCount, 1000, 'Reproduce the legacy cap in the environment');
assert.match(itemXml(entries[1].code), /<g:google_product_category>/, 'Actual vehicle parts retain the taxonomy override');
assert(!itemXml(entries[2].code).includes('<g:google_product_category>'), 'Tools use automatic categorization instead of a false vehicle-parts category');
assert(!itemXml(entries[3].code).includes('<g:google_product_category>'), 'Mixed accessories do not get a guessed category');
for (const prepared of [null, { ...capped, pricing: { ...capped.pricing, generatedAt: Date.now() - 3_600_001 } }]) {
  const writes = [];
  const route = load('app/google-merchant-feed.xml/route.ts', {
    'app/lib/google-merchant-feed': feed, 'app/lib/catalog-server': catalog,
    'app/lib/merchant-feed-pricing': pricing,
    'app/lib/merchant-feed-store': { readMerchantFeedSnapshot: async () => prepared, writeMerchantFeedSnapshot: async value => { writes.push(value); } },
    'app/lib/site-url': { getSiteUrl: () => 'https://partson.shop' },
    'app/lib/xml-entities': { normalizeInvalidXmlEntities: value => value },
  });
  const response = await route.GET(new Request('https://partson.shop/google-merchant-feed.xml'));
  assert.equal(response.status, 200);
  const xml = await response.text();
  assert.equal((xml.match(/<item>/g) || []).length, 1600, 'Both initial and hourly HTTP regeneration must preserve the full catalog despite the environment cap');
  assert(xml.includes('<g:id>C-01600</g:id>'), 'Products after number 1000 remain advertised');
  assert(!xml.includes('<g:id>NO-PHOTO</g:id>') && !xml.includes('<g:id>NO-PRICE</g:id>'));
  assert(!xml.includes('<g:id>DUPLICATE</g:id>'), 'Canonical duplicates are removed across source chunks');
  assert(xml.includes('<g:price>500.00 UAH</g:price>'), 'The canonical record retains its original public price');
  assert(writes[0].catalogEntries.some(entry => entry.code === 'DUPLICATE'), 'Exact-code source records remain intact');
  // 160 without store stock: entries[0] deliverable by the supplier, entries[20] a backorder vehicle part.
  assert.equal((xml.match(/<g:availability>out of stock<\/g:availability>/g) || []).length, 158);
  assert.equal((xml.match(/<g:availability>backorder<\/g:availability>/g) || []).length, 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].itemCount, 1600, 'The shared XML snapshot must not be overwritten with a capped subset');
}
console.log('PASS Merchant HTTP refresh: 1000-item environment cap cannot truncate 1600 public products; initial/hourly refresh, stock, photos and prices verified.');
