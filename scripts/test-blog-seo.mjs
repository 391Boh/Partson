import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { buildBlogSitemapEntries } from '../app/lib/blog-sitemap.ts';

const template = '2026-11-30T00:00:00.000Z';
const posts = [
  { id: 'one', slug: 'pidhotovka-avto-do-zymy-shcho-pereviryty-i-zaminyty', title: 'Зима', content: '', excerpt: '', imageDataUrl: 'data:image/jpeg;base64,AA==', publishedAt: '2026-11-10', updatedAt: '2026-11-29' },
  { id: 'two', slug: 'older-edited', title: 'Редагована', content: '', excerpt: '', imageDataUrl: 'https://storage.googleapis.com/example/new.webp', publishedAt: '2026-11-01', updatedAt: '2026-11-30T10:00:00Z' },
  { id: 'three', slug: 'legacy', title: 'Архів', content: '', excerpt: '', imageDataUrl: 'data:image/jpeg;base64,AA==', createdAt: '2026-09-01' },
  { id: 'four', slug: 'no-cover', title: 'Без фото', content: '', excerpt: '', publishedAt: 'invalid' },
];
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
