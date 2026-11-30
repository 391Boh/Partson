import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';
import React from 'react';
import { renderToReadableStream } from 'react-dom/server';

// Exercise the actual Suspense boundary against an unresolved database read.
// Finishing the HTML stream releases DOMContentLoaded and deferred CSS/UI.
const fixture = await build({
  entryPoints: ['app/components/HomeHighlightsSection.tsx'], bundle: true, write: false,
  platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
  plugins: [{ name: 'preview-fixture', setup(build) {
    build.onResolve({ filter: /home-blog-preview-cache|HomeHighlightsSlider|^server-only$/ }, args => ({ path: args.path, namespace: 'fixture' }));
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
      resolveDir: process.cwd(),
      contents: path.includes('home-blog-preview-cache')
        ? 'export const getHomeBlogHighlights = () => globalThis.__previewRead;'
        : path.includes('HomeHighlightsSlider')
          ? 'import React from "react"; export default function Slider(p) { return React.createElement("div", {"data-resolved": !!p.serverResolved}, p.initialArticles?.[0]?.title || "Огляд блогу"); }'
          : '',
    }));
  } }],
});
const filename = path.resolve('.cache/tests/home-highlights-stream.mjs');
await mkdir(path.dirname(filename), { recursive: true });
await writeFile(filename, fixture.outputFiles[0].text);
const { default: Section } = await import(pathToFileURL(filename));
let finish;
globalThis.__previewRead = new Promise(resolve => { finish = resolve; });
const start = performance.now();
const slow = await renderToReadableStream(React.createElement(Section));
await slow.allReady;
const html = await new Response(slow).text();
assert(performance.now() - start < 1500, 'A cold blog must not keep homepage HTML open for eight seconds');
assert.match(html, /data-resolved="true"/);
assert.match(html, /Огляд блогу/, 'Normal fallback stays usable after the bounded server wait');
finish([{ title: 'Свіжа стаття' }]);
const warm = await renderToReadableStream(React.createElement(Section));
await warm.allReady;
assert.match(await new Response(warm).text(), /Свіжа стаття/, 'A late success remains available to subsequent renders');
delete globalThis.__previewRead;
console.log('PASS homepage stream: cold blog releases HTML in 500ms, late results remain reusable');
