import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { build } from "esbuild";

const fixture = await build({
  stdin: {
    resolveDir: process.cwd(), loader: "ts", contents: `
      export { GET as compact } from './app/llms.txt/route';
      export { GET as expanded } from './app/llms-full.txt/route';
      export { default as robots } from './app/robots';
      export { AI_DISCOVERY_LINKS, createAiTextResponse } from './app/lib/ai-discovery';
      export { STORE_ADDRESS, STORE_PHONE_DISPLAY } from './app/lib/seo-metadata';
    `,
  },
  bundle: true, write: false, platform: "node", format: "esm", packages: "external",
  define: { "process.env.NEXT_PUBLIC_SITE_URL": '"https://partson.shop/"' },
  plugins: [{ name: "server-marker", setup(builder) {
    builder.onResolve({ filter: /^server-only$/ }, () => ({ path: "server-only", namespace: "fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "" }));
  } }],
});
const filename = path.resolve(".cache/tests/ai-discovery.mjs");
await mkdir(path.dirname(filename), { recursive: true });
await writeFile(filename, fixture.outputFiles[0].text);
const { compact, expanded, robots, AI_DISCOVERY_LINKS, createAiTextResponse, STORE_ADDRESS, STORE_PHONE_DISPLAY } = await import(pathToFileURL(filename));

for (const [pathname, handler] of [["/llms.txt", compact], ["/llms-full.txt", expanded]]) {
  const response = handler();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(response.headers.get("content-language"), "en");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("cache-control"), /s-maxage=86400/);
  assert(response.headers.get("link").includes(`<https://partson.shop${pathname}>; rel="canonical"`));
  assert(!response.headers.get("x-robots-tag")?.includes("noindex"));
  const text = await response.text();
  assert.match(text, /^# PartsON/);
  assert(text.includes(STORE_ADDRESS) && text.includes(STORE_PHONE_DISPLAY), "Guide contacts follow the site's source of truth");
  for (const resource of ["/robots.txt", "/sitemap.xml", "/inform/delivery"]) assert(text.includes(`https://partson.shop${resource}`));
  assert(!/localhost|undefined|\[object Object\]/.test(text), "Published guides contain resolved canonical links and facts");
  assert(text.endsWith("\n"));
}
assert.equal(new Set(AI_DISCOVERY_LINKS.map(link => link.href)).size, 2);
assert(AI_DISCOVERY_LINKS.every(link => ["describedby", "help"].includes(link.rel)), "Guides describe the site rather than impersonating alternate product pages");
const plain = createAiTextResponse("public-verification-value");
assert.equal(plain.headers.get("link"), null, "IndexNow verification responses do not advertise AI guides or an undefined canonical");
assert.equal(plain.headers.get("content-language"), null);

const config = robots();
for (const agent of ["*", "OAI-SearchBot", "ChatGPT-User", "GPTBot", "PerplexityBot", "Claude-SearchBot", "Claude-User"]) {
  const group = config.rules.find(rule => [rule.userAgent].flat().includes(agent));
  assert(group, `${agent}: explicit crawler policy`);
  assert(group.allow.includes("/") && group.allow.includes("/api/blog/og-image/"));
  for (const resource of ["/api/", "/__health", "/*?search=", "/*&search="]) assert(group.disallow.includes(resource), `${agent}: service exclusions retained`);
  assert(!group.disallow.includes("/"));
}
const training = config.rules.find(rule => [rule.userAgent].flat().includes("ClaudeBot"));
assert.equal(training.crawlDelay, 3);
assert(training.disallow.includes("/product-image/"));
assert(config.sitemap.includes("https://partson.shop/sitemap.xml"));
console.log("PASS AI discovery: canonical text guides, shared contacts, descriptive links and crawler access with service exclusions");
