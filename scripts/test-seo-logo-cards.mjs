// Verify that every brand and producer resolves to a usable link preview.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { verifyLogoCard } from "./lib/seo-logo-card.mjs";
import path from "node:path";
import sharp from "sharp";
import { carBrands } from "../app/components/carBrands.tsx";
import { PRODUCER_LOGO_FILES } from "../app/generated/producer-logos.ts";
import { SEO_LOGO_CARDS } from "../app/generated/seo-logo-cards.ts";
import { logoSeoImage } from "../app/lib/directory-seo-image.ts";

const publicFile = (url) => path.join(process.cwd(), "public", decodeURIComponent(url));

for (const brand of carBrands) {
  const image = logoSeoImage(brand.logo, `Логотип ${brand.name}`);
  assert.ok(image, `${brand.name}: logo card for ${brand.logo}`);
  assert.match(image.url, /^\/seo-logos\/.+\.webp$/u);
  assert.equal(image.width, 1200);
  assert.equal(image.height, 675);
}
for (const [key, logo] of Object.entries(PRODUCER_LOGO_FILES)) {
  assert.ok(logoSeoImage(logo, key), `producer ${key}: logo card for ${logo}`);
}
// Encoded and plain spellings of a name with a space resolve alike.
assert.equal(
  logoSeoImage("/Brands/BLUE PRINT.webp", "x")?.url,
  logoSeoImage("/Brands/BLUE%20PRINT.webp", "x")?.url
);
assert.equal(logoSeoImage(null, "x"), null);
assert.equal(logoSeoImage("/Brands/missing-logo.svg", "x"), null);

const urls = Object.values(SEO_LOGO_CARDS);
assert.equal(new Set(urls).size, urls.length, "logo filenames must be unique");
for (const [source, card] of Object.entries(SEO_LOGO_CARDS)) {
  assert.ok(existsSync(publicFile(source)), source);
  await verifyLogoCard(publicFile(card), card);
}

// Exercise the actual CLI in an isolated fixture. A failure after a valid
// changed logo must not replace any previous file or the manifest.
const fixture = mkdtempSync(path.join(tmpdir(), "partson-logo-test-"));
try {
  const file = (name) => path.join(fixture, name);
  const run = () => spawnSync(process.execPath, [path.resolve("scripts/generate-seo-logo-cards.mjs")], {
    cwd: fixture, encoding: "utf8",
  });
  const logo = (color) => `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><circle cx="40" cy="30" r="25" fill="${color}"/></svg>`;
  for (const dir of ["Brands", "Carlogo", "Carlogo/optimized"]) {
    mkdirSync(file(`public/${dir}`), { recursive: true });
    writeFileSync(file(`public/${dir}/A.svg`), logo("blue"));
  }
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const manifest = file("app/generated/seo-logo-cards.ts");
  const rendered = file("public/seo-logos/brand-a-svg.webp");
  const before = [manifest, rendered].map((name) => readFileSync(name));
  writeFileSync(file("public/Brands/A.svg"), logo("red"));
  const broken = file("public/Carlogo/optimized/B.svg");
  writeFileSync(broken, "broken image");
  const failed = run();
  assert.notEqual(failed.status, 0);
  assert.deepEqual([manifest, rendered].map((name) => readFileSync(name)), before);
  writeFileSync(broken, logo("green"));
  const recovered = run();
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.notDeepEqual(readFileSync(rendered), before[1]);
  assert.match(readFileSync(manifest, "utf8"), /car-optimized-b-svg\.webp/);
  const blank = await sharp({ create: { width: 1200, height: 675, channels: 3, background: "white" } }).webp().toBuffer();
  await assert.rejects(verifyLogoCard(blank, "blank"), /blank or low-contrast/);
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
console.log("seo logo cards: ok");
