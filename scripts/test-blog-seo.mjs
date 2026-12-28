import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { NextResponse } from 'next/server.js';
import { blogDescription, blogInlineMedia, blogPageImage, blogPlainText, blogSearchTitle, blogPostCover, blogPostPath, blogSocialImage } from '../app/lib/blog-seo.ts';
import { findBlogTopics, linkBlogTopics } from '../app/lib/blog-topic-links.ts';
import { buildBlogSitemapEntries } from '../app/lib/blog-sitemap.ts';

const template = '2026-11-30T00:00:00.000Z';
const posts = [
  { id: 'one', slug: 'pidhotovka-avto-do-zymy-shcho-pereviryty-i-zaminyty', title: 'Зима', content: '', excerpt: '', imageDataUrl: 'data:image/jpeg;base64,AA==', publishedAt: '2026-11-10', updatedAt: '2026-11-29' },
  { id: 'two', slug: 'older-edited', title: 'Редагована', content: '', excerpt: '', imageDataUrl: 'https://storage.googleapis.com/example/new.webp', publishedAt: '2026-11-01', updatedAt: '2026-11-30T10:00:00Z' },
  { id: 'three', slug: 'legacy', title: 'Архів', content: '', excerpt: '', imageDataUrl: 'data:image/jpeg;base64,AA==', createdAt: '2026-09-01' },
  { id: 'four', slug: 'no-cover', title: 'Без фото', content: '', excerpt: '', publishedAt: 'invalid' },
];
const filters = "Фільтри на ТО: масляний, повітряний, салонний, паливний — коли міняти";
assert.match(blogSearchTitle(filters), /^Коли міняти фільтри/);
assert.equal(blogSearchTitle("Новий заголовок"), "Новий заголовок");
assert.equal(blogPlainText("**Коли** міняти [фільтр](/groups)?"), "Коли міняти фільтр?");
const noExcerpt = { ...posts[0], content: "## Зима\n\nПеревірте **акумулятор** і [гальма](/groups)." };
assert.equal(blogDescription(noExcerpt), "Перевірте акумулятор і гальма.");
assert.equal(blogDescription({ ...noExcerpt, excerpt: noExcerpt.title }), blogDescription(noExcerpt));
assert.ok(blogDescription({ ...noExcerpt, excerpt: "Олива ".repeat(50) }).length <= 160);
const media = blogInlineMedia("https://partson.shop", [
  "/api/blog/og-image/photo?i=0", "", "data:image/jpeg;base64,AA==", "https://", "https://storage.googleapis.com/unused.jpg",
], [" Фото деталі "], 4);
assert.deepEqual(media, [{ "@type": "ImageObject", contentUrl: "https://partson.shop/api/blog/og-image/photo?i=0", caption: "Фото деталі" }]);
assert.equal(findBlogTopics("Як підібрати запчастину за VIN-кодом")[0]?.href, "/pidbir-za-vin");
assert.equal(findBlogTopics("Підбір за vintage").length, 0);
assert.equal(linkBlogTopics("Підбір за VIN і підбір за VIN", new Set()).filter(part => part.href === "/pidbir-za-vin").length, 1);

const entries = buildBlogSitemapEntries(posts, template);
assert.equal(entries[0].lastModified, '2026-11-30T10:00:00.000Z', 'An edit to an older article updates the blog listing date');
assert.equal(entries[1].lastModified, '2026-11-29T00:00:00.000Z', 'Article dates remain their own content dates');
assert.match(entries[1].images[0].loc, /^\/images\/blog\/editorial-v1\/winter-1200.webp$/);
assert.equal(entries[2].images[0].loc, posts[1].imageDataUrl);
assert.match(entries[3].images[0].loc, /^\/api\/blog\/og-image\/legacy\?v=/);
assert.equal(entries[3].lastModified, '2026-09-01T00:00:00.000Z');
assert.equal(entries[4].images, undefined, 'Removed images must not become a logo masquerading as an article cover');
assert.equal(entries[4].lastModified, template);
assert.equal(buildBlogSitemapEntries([], template)[0].lastModified, template);
assert(!JSON.stringify(entries).includes('data:image'), 'Sitemaps carry short fetchable image URLs');

const api = {};
let databaseReads = 0, cacheReads = 0, fail = false;
vm.runInNewContext(ts.transpileModule(readFileSync('app/lib/blog.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: api, console: { error() {} }, setTimeout, clearTimeout,
  require(name) {
    if (name === 'server-only') return {};
    if (name === 'react') return { cache: fn => fn };
    if (name === 'next/cache') return { unstable_cache: fn => (...args) => { cacheReads++; return fn(...args); } };
    if (name === 'app/lib/firebase-admin') return { getFirebaseAdminDb: () => ({ collection: () => ({ doc: () => ({ get: async () => {
      databaseReads++;
      if (fail) throw new Error('database unavailable');
      return { exists: false };
    } }) }) }) };
    throw new Error(name);
  },
});
for (const slug of ['', '/', 'nested/post', '%2F', 'bad\\post', '.', '..', 'a\u0000b', 'x'.repeat(513)]) {
  assert.equal(await api.getPublishedBlogPostBySlug(slug), null);
}
assert.equal(cacheReads, 0, 'Invalid route segments never enter the data cache');
assert.equal(databaseReads, 0, 'Invalid route segments never reach Firestore');
assert.equal(await api.getPublishedBlogPostBySlug('real-missing-article'), null);
assert.equal(databaseReads, 1);
fail = true;
await assert.rejects(api.getPublishedBlogPostBySlug('valid-article'), /database unavailable/, 'A transient failure must not turn a real article into a cached 404');
console.log('PASS blog SEO: real cover URLs, accurate dates, malformed-slug 404 gate and preserved transient errors');

const origin = 'https://partson.shop';
assert.equal(entries[0].images[0].loc, entries[1].images[0].loc);
assert.equal(buildBlogSitemapEntries([], template)[0].images, undefined);
const revisedBlog = buildBlogSitemapEntries(posts, '2026-12-22T00:00:00.000Z');
assert.equal(revisedBlog[0].lastModified, '2026-12-22T00:00:00.000Z');
assert.equal(revisedBlog[1].lastModified, entries[1].lastModified, 'A listing revision preserves article dates');
assert.equal(blogPostPath('тема #1'), '/blog/' + encodeURIComponent('тема #1'));
for (const [index, post] of posts.entries()) {
  const primary = blogPageImage(origin, post);
  const cover = blogPostCover(post);
  const social = blogSocialImage(post);
  if (!post.imageDataUrl) {
    assert.equal(primary, undefined);
    assert.equal(social, null);
    assert.equal(cover, undefined);
    continue;
  }
  assert.equal(primary.url, new URL(entries[index + 1].images[0].loc, origin).href);
  assert.equal(social.url, cover.variants[0]);
  assert.equal(cover.variants.length, 3);
  assert(!JSON.stringify(cover).includes('data:image'));
}
assert.equal(blogSocialImage(posts[0]).width, 1200);
assert.equal(blogSocialImage(posts[1]).width, undefined);
assert.equal(blogPostCover(posts[2]).src, entries[3].images[0].loc);
const fluids = 'Моторні оливи, антифриз та гальмівна рідина';
assert.deepEqual(findBlogTopics(fluids).map(t => t.href), ['/groups/olyvy-ridyny-ta-avtokhimiya']);
assert.equal(linkBlogTopics(fluids, new Set()).filter(t => typeof t !== 'string').length, 1);

const route = {};
let unavailable = false, storageStatus = 404;
const imageMocks = {
  'next/server': { NextResponse }, sharp: {},
  'app/lib/blog': { getPublishedBlogPostBySlug: async slug => {
    if (unavailable) throw new Error('offline');
    return posts.find(p => p.slug === slug) || null;
  } },
  'app/lib/home-blog-cover': { getHomeBlogCover: async () => { throw new Error('offline'); } },
  'app/lib/blog-media': await import('../app/lib/blog-media.ts'),
};
vm.runInNewContext(ts.transpileModule(readFileSync('app/api/blog/og-image/[slug]/route.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: route, URL, Buffer, AbortSignal, require(name) { assert(name in imageMocks); return imageMocks[name]; },
  fetch: async () => new Response(null, { status: storageStatus }),
});
const get = (slug, query = '') => route.GET(new Request(origin + '/api/blog/og-image/' + slug + query), { params: Promise.resolve({ slug }) });
assert.equal((await get('missing')).status, 404);
assert.equal((await get('legacy', '?v=1')).status, 200);
assert.equal((await get('no-cover')).status, 404);
assert.equal((await get('older-edited', '?ar=4x3')).status, 404);
storageStatus = 503;
assert.equal((await get('older-edited', '?ar=4x3')).status, 503);
unavailable = true;
for (const query of ['?v=123', '?preview=1']) {
  const response = await get('legacy', query);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'no-store');
}
console.log('PASS blog cover, article previews, catalog links and temporary image failures');
