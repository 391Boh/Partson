// Cut the seasonal block's photos (winter showcase + new arrivals) out of their white studio background and
// trace a vector hover contour around each product silhouette, so the cards
// can sit directly on the section's frost gradient.
// Run after refreshing the thumbnails: npm run generate:home-winter-images
import { writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { HOME_ARRIVAL_IMAGES } from "../app/generated/home-arrival-images";
import { HOME_WINTER_IMAGES } from "../app/generated/home-winter-images";
import { HOME_ARRIVAL_CARDS } from "../app/lib/home-arrivals";

type Point = [number, number];

// Photos whose studio background also shows through a closed opening
// (the washer canister's handle).
const ENCLOSED_BACKGROUND_CODES = new Set(["РТ-00005643"]);

function simplify(points: Point[], tolerance = 1.1): Point[] {
  if (points.length <= 2) return points;
  const [ax, ay] = points[0], [bx, by] = points.at(-1)!;
  const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
  let furthest = 0, distance = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
    const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
    if (d > distance) { distance = d; furthest = i; }
  }
  return distance > tolerance
    ? [...simplify(points.slice(0, furthest + 1), tolerance).slice(0, -1), ...simplify(points.slice(furthest), tolerance)]
    : [points[0], points.at(-1)!];
}

// Closed Catmull-Rom spline through the simplified vertices, in source-pixel
// units: the traced mask is 4x the photo, so the curve has no pixel steps.
function contourPath(points: Point[], scale: number): string {
  const v = points.slice(0, -1).map(([x, y]) => [x / scale, y / scale] as Point);
  const n = v.length;
  const c = (point: Point) => point.map((value) => Number(value.toFixed(2))).join(",");
  let d = `M${c(v[0])}`;
  for (let i = 0; i < n; i++) {
    const p0 = v[(i - 1 + n) % n], p1 = v[i], p2 = v[(i + 1) % n], p3 = v[(i + 2) % n];
    const c1: Point = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Point = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${c(c1)} ${c(c2)} ${c(p2)}`;
  }
  return `${d}Z`;
}

function traceMask(mask: Uint8Array, width: number, height: number, scale = 1): string[] {
  const edges = new Map<number, number[]>();
  const stride = width + 1;
  const key = (x: number, y: number) => y * stride + x;
  const edge = (ax: number, ay: number, bx: number, by: number) => {
    const start = key(ax, ay), ends = edges.get(start) ?? [];
    ends.push(key(bx, by)); edges.set(start, ends);
  };
  const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!solid(x, y)) continue;
    if (!solid(x, y - 1)) edge(x, y, x + 1, y);
    if (!solid(x + 1, y)) edge(x + 1, y, x + 1, y + 1);
    if (!solid(x, y + 1)) edge(x + 1, y + 1, x, y + 1);
    if (!solid(x - 1, y)) edge(x, y + 1, x, y);
  }
  const paths: string[] = [];
  while (edges.size) {
    const start = edges.keys().next().value!;
    let current = start;
    const points: Point[] = [];
    do {
      points.push([current % stride, Math.floor(current / stride)]);
      const ends = edges.get(current);
      if (!ends?.length) break;
      const next = ends.pop()!;
      if (!ends.length) edges.delete(current);
      current = next;
    } while (current !== start);
    const area = points.reduce((sum, [x, y], i) => {
      const [nx, ny] = points[(i + 1) % points.length]; return sum + x * ny - nx * y;
    }, 0) / 2;
    // Small islands are printed text and specks, not the product silhouette.
    if (Math.abs(area) < 400 * scale * scale * 4) continue;
    paths.push(contourPath(simplify([...points, points[0]], 0.45 * scale), scale));
  }
  return paths;
}

async function main() {
  // The arrivals already own a teal `.outline.svg` (HomeNewArrivalsBanner, off-season),
  // so their frost contour gets its own suffix.
  const jobs = [
    ...Object.entries(HOME_WINTER_IMAGES).map(([code, image]) => ({ code, image, outline: ".outline.svg" })),
    ...HOME_ARRIVAL_CARDS.map(({ code }) => ({ code, image: HOME_ARRIVAL_IMAGES[code], outline: ".frost-outline.svg" })),
  ];
  for (const { code, image, outline } of jobs) {
    const file = path.join(process.cwd(), "public", image.src);
    const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width, height, channels } = info;
    const size = width * height;
    // Background = near-white pixels connected to the image border. White
    // labels inside the product stay opaque.
    const light = new Uint8Array(size);
    for (let i = 0; i < size; i++) light[i] = Math.min(...data.subarray(i * channels, i * channels + 3)) >= 232 ? 1 : 0;
    const background = new Uint8Array(size);
    const queue: number[] = [];
    const seed = (i: number) => { if (light[i] && !background[i]) { background[i] = 1; queue.push(i); } };
    for (let x = 0; x < width; x++) { seed(x); seed((height - 1) * width + x); }
    for (let y = 0; y < height; y++) { seed(y * width); seed(y * width + width - 1); }
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const i = queue[cursor], x = i % width, y = (i - x) / width;
      if (x > 0) seed(i - 1);
      if (x < width - 1) seed(i + 1);
      if (y > 0) seed(i - width);
      if (y < height - 1) seed(i + width);
    }
    // Enclosed background: the washer canister's handle opening is studio
    // white the border flood cannot reach. Only for listed photos — white
    // labels on other products must stay opaque.
    if (ENCLOSED_BACKGROUND_CODES.has(code)) {
      const visited = new Uint8Array(size);
      for (let i = 0; i < size; i++) {
        if (!light[i] || background[i] || visited[i]) continue;
        const region = [i]; visited[i] = 1;
        let white = 0;
        for (let cursor = 0; cursor < region.length; cursor++) {
          const p = region[cursor], x = p % width, y = (p - x) / width;
          if (Math.min(...data.subarray(p * channels, p * channels + 3)) >= 244) white++;
          for (const q of [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, y > 0 ? p - width : -1, y < height - 1 ? p + width : -1]) {
            if (q < 0 || !light[q] || background[q] || visited[q]) continue;
            visited[q] = 1; region.push(q);
          }
        }
        if (region.length >= size * 0.002 && white >= region.length * 0.85) for (const p of region) background[p] = 1;
      }
    }

    // Drop specks: foreground islands under ~0.07% of the photo become background.
    const speck = Math.max(40, Math.round(size * 0.0007));
    const foreground = new Uint8Array(size);
    for (let i = 0; i < size; i++) foreground[i] = background[i] ? 0 : 1;
    const seen = new Uint8Array(size);
    const components: number[][] = [];
    for (let i = 0; i < size; i++) {
      if (!foreground[i] || seen[i]) continue;
      const component = [i]; seen[i] = 1;
      for (let cursor = 0; cursor < component.length; cursor++) {
        const p = component[cursor], x = p % width, y = (p - x) / width;
        for (const n of [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, y > 0 ? p - width : -1, y < height - 1 ? p + width : -1]) {
          if (n < 0 || !foreground[n] || seen[n]) continue;
          seen[n] = 1; component.push(n);
        }
      }
      if (component.length < speck) component.forEach((p) => { foreground[p] = 0; });
      else components.push(component);
    }
    // Inset thumbnails and loose captions in supplier photos (a small copy of
    // the wiper in its corner) are not the product: islands under 2.5% of
    // the largest piece go.
    const largest = Math.max(0, ...components.map((component) => component.length));
    const bounds = (component: number[]) => {
      let minX = width, minY = height, maxX = 0, maxY = 0;
      for (const p of component) {
        const x = p % width, y = (p - x) / width;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      return { minX, minY, maxX, maxY };
    };
    // A framed inset view drawn into a corner: its frame touches the photo's
    // edge and stays within a quarter of it; whatever sits inside goes too.
    const insets = components.filter((component) => component.length !== largest).map(bounds).filter((box) =>
      (box.minX === 0 || box.minY === 0 || box.maxX === width - 1 || box.maxY === height - 1)
      && box.maxX - box.minX < width * 0.25 && box.maxY - box.minY < height * 0.25);
    for (const component of components) {
      const box = bounds(component);
      const inInset = insets.some((inset) => box.minX >= inset.minX && box.maxX <= inset.maxX && box.minY >= inset.minY && box.maxY <= inset.maxY);
      if (component.length < largest * 0.025 || (component.length !== largest && inInset)) component.forEach((p) => { foreground[p] = 0; });
    }

    // Soft, anti-aliased alpha: the binary mask blurred by under a pixel.
    const mask = Buffer.alloc(size);
    for (let i = 0; i < size; i++) mask[i] = foreground[i] ? 255 : 0;
    const alpha = await sharp(mask, { raw: { width, height, channels: 1 } }).blur(0.6).extractChannel(0).raw().toBuffer();

    // Edge pixels carry the studio white blended in: take their colour from
    // the solid product pixels next to them, so no pale fringe shows on the
    // blue gradient.
    const isEdge = (i: number) => {
      const x = i % width, y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (foreground[ny * width + nx] !== foreground[i]) return true;
      }
      return false;
    };
    const edge = new Uint8Array(size);
    for (let i = 0; i < size; i++) if (alpha[i] > 0 && isEdge(i)) edge[i] = 1;
    const rgba = Buffer.alloc(size * 4);
    for (let i = 0; i < size; i++) {
      let r = data[i * channels], g = data[i * channels + 1], b = data[i * channels + 2];
      if (edge[i]) {
        const x = i % width, y = (i - x) / width;
        let sr = 0, sg = 0, sb = 0, count = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const n = ny * width + nx;
          if (!foreground[n] || edge[n]) continue;
          sr += data[n * channels]; sg += data[n * channels + 1]; sb += data[n * channels + 2]; count++;
        }
        if (count) { r = Math.round(sr / count); g = Math.round(sg / count); b = Math.round(sb / count); }
      }
      rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = alpha[i];
    }
    const cut = image.src.replace(/\.webp$/, ".cut.webp");
    await sharp(rgba, { raw: { width, height, channels: 4 } }).webp({ quality: 86, alphaQuality: 100, effort: 6 })
      .toFile(path.join(process.cwd(), "public", cut));

    // The contour is traced on a 4x, smoothed copy of the mask, then drawn
    // as a spline: no pixel stairs at any screen density.
    const scale = 4;
    const big = await sharp(mask, { raw: { width, height, channels: 1 } })
      .resize(width * scale, height * scale, { kernel: "cubic" }).blur(scale * 0.6).threshold(128).extractChannel(0).raw().toBuffer();
    const bigMask = new Uint8Array(big.length);
    for (let i = 0; i < big.length; i++) bigMask[i] = big[i] > 127 ? 1 : 0;
    const paths = traceMask(bigMask, width * scale, height * scale, scale);
    // White halo + deep blue line: readable over the blue gradient and over
    // both dark (battery, heater) and pale (washer) products.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" fill="none" stroke-linejoin="round" stroke-linecap="round"><defs><path id="contour" d="${paths.join("")}" vector-effect="non-scaling-stroke"/></defs><use href="#contour" stroke="#ffffff" stroke-width="4"/><use href="#contour" stroke="#1f6fa6" stroke-width="1.8"/></svg>\n`;
    await writeFile(path.join(process.cwd(), "public", image.src.replace(/\.webp$/, outline)), svg);
    console.log(`${code}: ${paths.length} contours`);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
