import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const load = (file, mocks) => {
  const exports = {};
  const source = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(source, { exports, process, URL, console, require: (name) => { assert.ok(mocks[name], name); return mocks[name]; } });
  return exports;
};

const site = 'https://partson.shop';
const constants = load('app/lib/product-image-constants.ts', {});
const loaded = load('app/lib/merchant-feed-images.ts', { './product-image-constants': constants });
// Plain copies: objects from the VM context have another realm's prototypes.
const resolveMerchantFeedImages = (options) => { const result = loaded.resolveMerchantFeedImages(options); return result && JSON.parse(JSON.stringify(result)); };

assert.deepEqual(
  resolveMerchantFeedImages({ siteUrl: site, hasCatalogPhoto: true, catalogPhotoPath: '/product-image/A/photo/a.webp', gallery: ['/product-gallery/a-2.webp'] }),
  { imageLink: `${site}/product-image/A/photo/a.webp`, additionalImageLinks: [`${site}/product-gallery/a-2.webp`] },
  'The 1C photo stays primary, gallery photos follow it'
);
const gallery = ['https://firebasestorage.googleapis.com/v0/b/x/o/productGallery%2FB%2F1.jpg?alt=media', 'https://firebasestorage.googleapis.com/v0/b/x/o/productGallery%2FB%2F2.jpg?alt=media'];
assert.deepEqual(
  resolveMerchantFeedImages({ siteUrl: site, hasCatalogPhoto: false, catalogPhotoPath: '/product-image/B/photo/b.webp', gallery }),
  { imageLink: gallery[0], additionalImageLinks: [gallery[1]] },
  'Without a 1C photo the product\'s own first gallery upload is primary (as on its page), not the 1C photo route'
);
assert.equal(resolveMerchantFeedImages({ siteUrl: site, hasCatalogPhoto: false, catalogPhotoPath: '/product-image/C/photo/c.webp', gallery: [] }), null, 'No photo of the product: no feed item');
assert.equal(resolveMerchantFeedImages({ siteUrl: site, hasCatalogPhoto: false, catalogPhotoPath: '', gallery: ['/partson-mark-v3.webp', 'http://insecure/x.jpg', '//cdn/x.jpg'] }), null, 'The shared placeholder and non-https URLs never count as a product photo');
assert.equal(resolveMerchantFeedImages({ siteUrl: site, hasCatalogPhoto: true, catalogPhotoPath: '/p.webp', gallery: Array.from({ length: 14 }, (_, i) => `/g/${i}.webp`) }).additionalImageLinks.length, 10, 'At most 10 additional images');

// The feed snapshot keeps gallery-only products and still drops photo-less ones.
const identity = (value) => value;
const db = { collectionGroup: () => ({ get: async () => ({ docs: [
  { ref: { parent: { parent: { id: 'GALLERY-ONLY', parent: { id: 'productGallery' } } } }, data: () => ({ url: gallery[0], uploadedAt: 1 }) },
] }) }) };
const feed = load('app/lib/google-merchant-feed.ts', {
  'server-only': {},
  'app/lib/product-identifiers': load('app/lib/product-identifiers.ts', {}),
  'app/lib/catalog-server': { fetchConfirmedEuroRate: async () => 50, fetchPriceEuroMapByLookupKeys: async () => ({}), toPriceUah: (euro, rate) => (euro > 0 ? euro * rate : null) },
  'app/lib/product-image-variant-path': { buildProductPhotoPath: ({ code }) => `/product-image/${code}/photo/${code}.webp` },
  'app/lib/merchant-feed-images': { resolveMerchantFeedImages },
  'app/lib/product-sitemap': { getAllProductSitemapEntries: async () => [
    { code: 'CATALOG', article: 'A1', producer: 'TRW', name: 'Колодки', quantity: 1, priceEuro: 10, hasPhoto: true },
    { code: 'GALLERY-ONLY', article: 'WA6773', producer: 'WIX', name: 'Фільтр', quantity: 1, priceEuro: 10, hasPhoto: false },
    { code: 'NO-PHOTO', article: 'R502', producer: 'TEKNOROT', name: 'Наконечник', quantity: 1, priceEuro: 10, hasPhoto: false },
  ] },
  'app/lib/catalog-label-format': { fixCatalogSpelling: identity, formatCatalogLabel: identity },
  'app/lib/product-seo-copy': { buildFitmentSummary: () => '' },
  'app/lib/product-fitment-format': { splitProductFitmentLine: () => null },
  'app/lib/product-url': { buildProductPath: ({ code }) => `/product/${code}`, buildVisibleProductName: identity },
  'app/lib/firebase-admin': { getFirebaseAdminDb: () => db },
  'app/lib/site-url': { getSiteUrl: () => site },
  'app/lib/public-product-price': { resolvePublicProductPriceEuro: (entry) => entry.priceEuro },
  'app/lib/merchant-feed-pricing': { createMerchantFeedPricing: (xml, prices) => ({ prices }) },
  'app/lib/shipping-policy': { SHIPPING_COUNTRY: 'UA', SHIPPING_HANDLING_DAYS: { min: 0, max: 1 }, SHIPPING_RATE_UAH: 80, SHIPPING_SERVICE: 'NP', SHIPPING_TRANSIT_DAYS: { min: 1, max: 3 }, SUPPLIER_HANDLING_DAYS: { min: 1, max: 3 } },
  'app/lib/supplier-availability': { getSupplierAvailableCodes: async () => new Set() },
  'app/lib/offer-availability': { backorderAvailabilityDate: () => '2027-01-10', resolveOfferAvailability: () => 'in_stock', VEHICLE_PART_SECTIONS: new Set() },
});
const snapshot = await feed.getGoogleMerchantFeedSnapshot({ siteUrl: site, maxItems: null });
const items = snapshot.xml.split('<item>').slice(1);
const item = (code) => items.find((xml) => xml.includes(`<g:id>${code}</g:id>`));
assert.equal(snapshot.itemCount, 2);
assert.match(item('CATALOG'), /<g:image_link>https:\/\/partson\.shop\/product-image\/CATALOG\/photo\/CATALOG\.webp<\/g:image_link>/);
assert.ok(item('GALLERY-ONLY').includes(`<g:image_link>${gallery[0].replace(/&/g, '&amp;')}</g:image_link>`), 'Gallery-only product uses its own upload');
assert.ok(!item('GALLERY-ONLY').includes('/product-image/GALLERY-ONLY/'), 'No link to the empty 1C photo route');
assert.equal(item('NO-PHOTO'), undefined, 'A product without any own photo stays out');
console.log('Merchant feed images passed: 1C photo first, gallery-only products keep their own photo, no placeholders.');
