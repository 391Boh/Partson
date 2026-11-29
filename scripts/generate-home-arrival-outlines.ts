// Trace a lightweight vector hover contour from each catalog photograph.
// The source photos are read only: no product pixels or catalog assets change.
// Run after refreshing thumbnails: npx tsx scripts/generate-home-arrival-outlines.ts
import { writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { HOME_ARRIVAL_CARDS } from "../app/lib/home-arrivals";
import { HOME_ARRIVAL_IMAGES } from "../app/generated/home-arrival-images";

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

// Round only the tiny tracing corners, preserving the product's proportions.
// Unlike a blur, these curves keep a fully opaque, sharply painted edge.
function contourPath(points: Point[]): string {
  const vertices = points.slice(0, -1);
  const coordinate = (point: Point) => point.map(value => Number(value.toFixed(2))).join(",");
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

async function main() {
  for (const { code } of HOME_ARRIVAL_CARDS) {
    const src = HOME_ARRIVAL_IMAGES[code].src;
    // Smooth compression noise in the tracing input, not in the displayed
    // photo or painted stroke. This avoids tracing individual JPEG artifacts.
    const { data, info } = await sharp(path.join(process.cwd(), "public", src)).removeAlpha().blur(0.7).raw().toBuffer({ resolveWithObject: true });
    const { width, height, channels } = info;
    const mask = new Uint8Array(width * height);
    // White backgrounds and faint studio shadows are excluded from the vector.
    for (let i = 0; i < mask.length; i++) mask[i] = Math.min(...data.subarray(i * channels, i * channels + 3)) < 231 ? 1 : 0;
    const visited = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] || visited[i]) continue;
      const component = [i]; visited[i] = 1;
      for (let cursor = 0; cursor < component.length; cursor++) {
        const pixel = component[cursor], x = pixel % width, y = Math.floor(pixel / width);
        for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
          const neighbor = ny * width + nx;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height || !mask[neighbor] || visited[neighbor]) continue;
          visited[neighbor] = 1; component.push(neighbor);
        }
      }
      if (component.length < 40) component.forEach(pixel => { mask[pixel] = 0; });
    }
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
      // Positive winding is the exterior. Interior white highlights/labels do
      // not acquire outlines, so the effect traces the product's silhouette.
      const area = points.reduce((sum, [x, y], i) => {
        const [nx, ny] = points[(i + 1) % points.length]; return sum + x * ny - nx * y;
      }, 0) / 2;
      if (area < 35) continue;
      const outline = simplify([...points, points[0]]);
      paths.push(contourPath(outline));
    }
    // A light separation line makes the teal equally clear over black tools
    // and pale packaging. Non-scaling strokes stay crisp at every card size.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" fill="none" stroke-linejoin="round" stroke-linecap="round"><defs><path id="contour" d="${paths.join("")}" vector-effect="non-scaling-stroke"/></defs><use href="#contour" stroke="#f0faf7" stroke-width="4"/><use href="#contour" stroke="#05747c" stroke-width="1.8"/></svg>\n`;
    const output = src.replace(/\.webp$/, ".outline.svg");
    await writeFile(path.join(process.cwd(), "public", output), svg);
    console.log(`${code}: ${paths.length} contours, ${svg.length} bytes`);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
