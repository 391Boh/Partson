// node scripts/test-group-suffix-redirects.mjs
// Old collision URLs ("palyvna-systema-2") redirect to the one group they
// named; ambiguous, unknown or real-name suffixes stay 404s.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const load = (file, modules) => {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: (name) => {
    assert(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, encodeURIComponent, console });
  return exports;
};
const slug = load("app/lib/seo-slug.ts", {});
const node = (label, slugValue, children = []) => ({ label, slug: slugValue, children, subgroups: children });
let dataset;
const redirects = load("app/lib/group-rename-redirects.ts", {
  "server-only": {},
  "next/cache": { unstable_cache: (fn) => fn },
  "app/lib/catalog-links": { buildGroupItemPath: (group, item) => `/groups/${group}/${item}` },
  "app/lib/catalog-admin-server": { GROUP_RENAMES_COLLECTION: "renames", GROUP_RENAMES_TAG: "renames" },
  "app/lib/firebase-admin": { getFirebaseAdminDb: () => { throw new Error("offline"); } },
  "app/lib/product-tree": { getProductTreeDataset: async () => dataset },
  "app/lib/seo-slug": slug,
});
const resolve = (...slugs) => redirects.resolveRenamedGroupRedirect(slugs);

dataset = { groups: [
  { ...node("Паливна система", "palyvna-systema"), subgroups: [node("Фільтр паливний", "filtr-palyvnyi")] },
  { ...node("Електрика та електроніка", "elektryka-ta-elektronika"), subgroups: [
    { ...node("Система запалення", "systema-zapalennya"), children: [] },
    { ...node("Комплект", "komplekt"), children: [] },
  ] },
  { ...node("Ходова", "khodova"), subgroups: [{ ...node("Комплект", "komplekt-2"), children: [] }] },
] };
assert.equal(await resolve("palyvna-systema-2"), "/groups/palyvna-systema");
assert.equal(await resolve("palyvna-systema-3"), "/groups/palyvna-systema");
assert.equal(await resolve("systema-zapalennya-2"), "/groups/elektryka-ta-elektronika/systema-zapalennya");
assert.equal(await resolve("elektryka-ta-elektronika", "systema-zapalennya-2"), "/groups/elektryka-ta-elektronika/systema-zapalennya",
  "a subgroup's own page, not its parent");
assert.equal(await resolve("neisnuyucha-hrupa-2"), null, "no group behind the base");
assert.equal(await resolve("palyvna-systema-1"), null, "allocateUniqueSlug starts at -2");
assert.equal(await resolve("palyvna-systema-2x"), null);
// "komplekt" names two current groups: which one the -3 meant is unknown.
assert.equal(await resolve("komplekt-3"), null, "ambiguous base stays 404");
// A rename behind the base: "Система щеплення" is now "Система зчеплення".
dataset.groups.push({ ...node("Привід", "pryvid"), subgroups: [{ ...node("Система зчеплення", "systema-zcheplennya"), children: [] }] });
assert.equal(await resolve(`${slug.buildPlainSeoSlug("Система щеплення")}-2`), "/groups/pryvid/systema-zcheplennya");
// Redirect targets are current pages: no chain, no loop.
for (const target of ["/groups/palyvna-systema", "/groups/elektryka-ta-elektronika/systema-zapalennya"]) {
  const segments = target.split("/").slice(2);
  assert(!/-\d+$/.test(segments.at(-1)));
}
console.log("group-suffix-redirects: ok");
