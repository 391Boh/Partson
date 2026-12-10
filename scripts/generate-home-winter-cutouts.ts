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

function contourPath(points: Point[]): string {
  const vertices = points.slice(0, -1);
  const coordinate = (point: Point) => point.map((value) => Number(value.toFixed(2))).join(",");
  const approach = (point: Point, neighbor: Point, radius: number): Point => {
    const distance = Math.hypot(neighbor[0] - point[0], neighbor[1] - point[1]);
    const t = distance ? radius / distance : 0;
    return [point[0] + (neighbor[0] - point[0]) * t, point[1] + (neighbor[1] - point[1]) * t];
  };
  return vertices.map((point, index) => {
    const previous = vertices[(index + vertices.length - 1) % vertices.length];
    const next = vertices[(index + 1) % vertices.length];
    const radius = Math.min(1.6, Math.hypot(previous[0] - point[0], previous[1] - point[1]) / 3, Math.hypot(next[0] - point[0], next[1] - point[1]) / 3);
    return `${index ? "L" : "M"}${coordinate(approach(point, previous, radius))}Q${coordinate(point)} ${coordinate(approach(point, next, radius))}`;
  }).join("") + "Z";
}

function traceMask(mask: Uint8Array, width: number, height: number): string[] {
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
    if (area < 400) continue;
    paths.push(contourPath(simplify([...points, points[0]])));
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
    // Drop specks: foreground islands under 40 px become background.
    const foreground = new Uint8Array(size);
    for (let i = 0; i < size; i++) foreground[i] = background[i] ? 0 : 1;
    const seen = new Uint8Array(size);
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
      if (component.length < 40) component.forEach((p) => { foreground[p] = 0; });
    }

    // Feathered alpha (3x3 box blur) keeps anti-aliased edges soft against the gradient.
    const alpha = new Uint8Array(size);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let sum = 0, count = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        sum += foreground[ny * width + nx]; count++;
      }
      alpha[y * width + x] = foreground[y * width + x] ? Math.round((255 * sum) / count) : Math.round((128 * sum) / count);
    }
    const rgba = Buffer.alloc(size * 4);
    for (let i = 0; i < size; i++) {
      rgba[i * 4] = data[i * channels]; rgba[i * 4 + 1] = data[i * channels + 1]; rgba[i * 4 + 2] = data[i * channels + 2];
      rgba[i * 4 + 3] = alpha[i];
    }
    const cut = image.src.replace(/\.webp$/, ".cut.webp");
    await sharp(rgba, { raw: { width, height, channels: 4 } }).webp({ quality: 82, alphaQuality: 90, effort: 6 })
      .toFile(path.join(process.cwd(), "public", cut));

    const paths = traceMask(foreground, width, height);
    // White halo + deep blue line: readable over the blue gradient and over
    // both dark (battery, heater) and pale (washer) products.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" fill="none" stroke-linejoin="round" stroke-linecap="round"><defs><path id="contour" d="${paths.join("")}" vector-effect="non-scaling-stroke"/></defs><use href="#contour" stroke="#ffffff" stroke-width="4"/><use href="#contour" stroke="#1f6fa6" stroke-width="1.8"/></svg>\n`;
    await writeFile(path.join(process.cwd(), "public", image.src.replace(/\.webp$/, outline)), svg);
    console.log(`${code}: ${paths.length} contours`);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
