// Generate raster images for page metadata and link previews. Keep each logo
// inside the central square so a square crop still shows the whole logo.
// Rerun after adding or replacing a logo file:
//   node scripts/generate-seo-logo-cards.mjs
// Writes public/seo-logos/*.webp and app/generated/seo-logo-cards.ts.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { CARD_HEIGHT as HEIGHT, CARD_WIDTH as WIDTH, verifyLogoCard } from "./lib/seo-logo-card.mjs";

const root = process.cwd();
// Inside the centred 675×675 square, with margin.
const BOX_WIDTH = 560;
const BOX_HEIGHT = 380;
const OUT_DIR = path.join(root, "public", "seo-logos");
const SOURCES = [
  { dir: path.join(root, "public", "Brands"), url: "/Brands", prefix: "brand-" },
  { dir: path.join(root, "public", "Carlogo"), url: "/Carlogo", prefix: "car-" },
  { dir: path.join(root, "public", "Carlogo", "optimized"), url: "/Carlogo/optimized", prefix: "car-optimized-" },
];
const LOGO = /\.(png|jpe?g|webp|svg)$/i;

const slug = (value) =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

// A white-on-transparent logo (made for dark headers) vanishes on white: such
// a card is rendered on the site's dark slate instead.
const DARK = "#0f172a";
const inkShare = async (buffer, background) => {
  const { data } = await sharp(buffer).flatten({ background }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const level = background === DARK ? 15 : 255;
  let ink = 0;
  for (const value of data) if (Math.abs(value - level) > 20) ink += 1;
  return ink / data.length;
};

// A logo drawn on its own solid plate (Dodge's black square): the card takes
// the plate's colour, so the logo is not a small dark box on white.
const plateColour = async (buffer) => {
  const { data, info } = await sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => Array.from(data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3));
  const corners = [at(1, 1), at(info.width - 2, 1), at(1, info.height - 2), at(info.width - 2, info.height - 2)];
  const [first] = corners;
  const same = corners.every((c) => c.every((v, i) => Math.abs(v - first[i]) < 10));
  const luminance = 0.2126 * first[0] + 0.7152 * first[1] + 0.0722 * first[2];
  if (!same || luminance > 200) return null;
  // A plate fills most of the logo's box; coloured lettering does not.
  let filled = 0;
  for (let i = 0; i < data.length; i += 3) {
    if (Math.abs(data[i] - first[0]) < 24 && Math.abs(data[i + 1] - first[1]) < 24 && Math.abs(data[i + 2] - first[2]) < 24) filled += 1;
  }
  if (filled / (data.length / 3) < 0.6) return null;
  return `#${first.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
};

const renderLogo = async (file, background) => {
  const input = readFileSync(file);
  const isSvg = /\.svg$/i.test(file);
  // Rasterize SVGs at about 2400 px on the long side, whatever their viewBox.
  let base = sharp(input);
  if (isSvg) {
    const { width = 0, height = 0 } = await sharp(input, { density: 72 }).metadata();
    const density = Math.min(1200, Math.max(1, (72 * 2400) / Math.max(width, height, 1)));
    base = sharp(input, { density });
  }
  const flattened = await base
    .flatten({ background })
    .png()
    .toBuffer();
  let trimmed = flattened;
  try {
    trimmed = await sharp(flattened).trim({ background, threshold: 12 }).png().toBuffer();
  } catch {
    // An all-white image cannot be trimmed: keep it as it is.
  }
  return sharp(trimmed)
    .resize({ width: BOX_WIDTH, height: BOX_HEIGHT, fit: "inside", kernel: "lanczos3" })
    .png()
    .toBuffer();
};

// Stage on the same filesystem. Rendering errors must leave the last
// complete set of images and its manifest available to running servers.
const staging = mkdtempSync(path.join(root, ".seo-logos-"));
try {
  const cards = {};
  const outputs = new Set();
  for (const { dir, url, prefix } of SOURCES) {
    const files = readdirSync(dir).filter((entry) => LOGO.test(entry)).sort();
    if (!files.length) throw new Error(`No logo sources in ${dir}`);
    for (const name of files) {
      const logoUrl = `${url}/${encodeURIComponent(name)}`;
      const outName = `${prefix}${slug(path.parse(name).name)}-${slug(path.extname(name))}.webp`;
      if (outputs.has(outName)) throw new Error(`Duplicate logo filename: ${outName}`);
      outputs.add(outName);
      const file = path.join(dir, name);
      let background = "#ffffff";
      let logo = await renderLogo(file, background);
      const plate = await plateColour(logo);
      if (plate) {
        background = plate;
        logo = await renderLogo(file, background);
      } else if ((await inkShare(logo, background)) < 0.01) {
        background = DARK;
        logo = await renderLogo(file, background);
      }
      const card = await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background } })
        .composite([{ input: logo, gravity: "centre" }])
        .webp({ quality: 90 })
        .toBuffer();
      await verifyLogoCard(card, logoUrl);
      writeFileSync(path.join(staging, outName), card);
      cards[logoUrl] = `/seo-logos/${outName}`;
    }
  }
  const manifest = "seo-logo-cards.ts";
  writeFileSync(
    path.join(staging, manifest),
    `// Generated by scripts/generate-seo-logo-cards.mjs — do not edit.\n` +
      `// Logo file in /public → its ${WIDTH}×${HEIGHT} WebP card for search and link previews.\n` +
      `export const SEO_LOGO_CARD_SIZE = { width: ${WIDTH}, height: ${HEIGHT} } as const;\n` +
      `export const SEO_LOGO_CARDS: Record<string, string> = ${JSON.stringify(cards, null, 2)};\n`
  );

  // Replace individual files atomically. Old URLs keep working during the
  // switch and for cached pages. Publish the manifest only after all images.
  const publish = (name, dir) => {
    const target = path.join(dir, name);
    const source = path.join(staging, name);
    if (existsSync(target) && readFileSync(target).equals(readFileSync(source))) return;
    renameSync(source, target);
  };
  const generated = path.join(root, "app", "generated");
  mkdirSync(generated, { recursive: true });
  mkdirSync(OUT_DIR, { recursive: true });
  for (const name of outputs) publish(name, OUT_DIR);
  publish(manifest, generated);
  console.log(`[seo-logo-cards] ${outputs.size} cards verified`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
