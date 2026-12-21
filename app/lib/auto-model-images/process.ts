// One processing path for the CLI and the admin API: validate the file,
// segment the car (rembg in a child process) unless it already has a real
// alpha channel, clean the mask, check the framing, then place the car on a
// shared 16:9 canvas with one wheel line and render the WebP variants.
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import sharp from "sharp";

import { AUTO_MODEL_IMAGE_WIDTHS, type AutoModelImageWidth } from "app/lib/auto-model-images/store";

const execFileAsync = promisify(execFile);

export const MAX_INPUT_BYTES = 15 * 1024 * 1024;
export const MAX_INPUT_PIXELS = 50_000_000;
export const MIN_INPUT_WIDTH = 900;
const ALLOWED_FORMATS = new Set(["jpeg", "png", "webp"]);

// Canvas: 16:9, car bottom on a fixed wheel line, 6% side margins.
const CANVAS_RATIO = 16 / 9;
const MARGIN_X = 0.06;
const MARGIN_TOP = 0.07;
const MARGIN_BOTTOM = 0.06;

export class AutoModelImageInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AutoModelImageInputError";
  }
}

export interface InspectedInput {
  format: string;
  width: number;
  height: number;
  hasUsableAlpha: boolean;
}

/** Real format, byte size and pixel count, from the bytes rather than a name or a MIME header. */
export async function inspectInput(buffer: Buffer): Promise<InspectedInput> {
  if (buffer.length === 0) throw new AutoModelImageInputError("empty file");
  if (buffer.length > MAX_INPUT_BYTES) throw new AutoModelImageInputError(`file larger than ${MAX_INPUT_BYTES / 1024 / 1024} MB`);
  let meta: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    meta = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch {
    throw new AutoModelImageInputError("not a readable image");
  }
  if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) throw new AutoModelImageInputError("only JPEG, PNG or WebP");
  const rotated = (meta.orientation ?? 1) >= 5;
  const width = (rotated ? meta.height : meta.width) ?? 0;
  const height = (rotated ? meta.width : meta.height) ?? 0;
  if (!width || !height || width * height > MAX_INPUT_PIXELS) throw new AutoModelImageInputError("image too large in pixels");
  if (width < MIN_INPUT_WIDTH) throw new AutoModelImageInputError(`image narrower than ${MIN_INPUT_WIDTH}px`);

  let hasUsableAlpha = false;
  if (meta.hasAlpha) {
    // A cut-out already: a real share of fully transparent pixels.
    const { data, info } = await sharp(buffer).rotate().resize({ width: 256 }).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
    let clear = 0;
    for (let i = 0; i < data.length; i++) if (data[i] < 8) clear++;
    hasUsableAlpha = clear / (info.width * info.height) > 0.08;
  }
  return { format: meta.format, width, height, hasUsableAlpha };
}

export interface SegmenterOptions {
  python?: string;
  model?: string;
  timeoutMs?: number;
}

const segmentScript = () => join(/* turbopackIgnore: true */ process.cwd(), "scripts", "auto-model-images", "segment.py");

export const segmenterAvailable = async (options: SegmenterOptions = {}) => {
  const python = options.python ?? process.env.AUTO_MODEL_IMAGES_PYTHON ?? "python3";
  try {
    await execFileAsync(python, ["-c", "import rembg"], { timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
};

/**
 * A long-lived rembg process for bulk imports: the model loads once. Still a
 * child process, never inside the shop server.
 */
export class SegmentWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private lines: string[] = [];
  private waiters: Array<(line: string) => void> = [];

  constructor(private readonly options: SegmenterOptions = {}) {}

  private nextLine(timeoutMs: number) {
    const queued = this.lines.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((waiter) => waiter !== done);
        this.close();
        reject(new Error("segmentation timed out"));
      }, timeoutMs);
      const done = (line: string) => {
        clearTimeout(timer);
        resolve(line);
      };
      this.waiters.push(done);
    });
  }

  private async start() {
    if (this.child) return;
    const python = this.options.python ?? process.env.AUTO_MODEL_IMAGES_PYTHON ?? "python3";
    const model = this.options.model ?? process.env.AUTO_MODEL_IMAGES_SEG_MODEL ?? "isnet-general-use";
    const child = spawn(python, ["-I", segmentScript(), "--serve", model], { stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    let pending = "";
    child.stdout.on("data", (chunk: Buffer) => {
      pending += chunk.toString("utf8");
      let index;
      while ((index = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, index);
        pending = pending.slice(index + 1);
        const waiter = this.waiters.shift();
        if (waiter) waiter(line);
        else this.lines.push(line);
      }
    });
    child.stderr.resume();
    child.on("exit", () => {
      if (this.child === child) this.child = null;
    });
    const ready = await this.nextLine(240_000);
    if (ready !== "ready") throw new Error(`segmenter failed to start: ${ready}`);
  }

  async segment(buffer: Buffer): Promise<Buffer> {
    await this.start();
    const dir = await mkdtemp(join(tmpdir(), "auto-model-seg-"));
    try {
      const input = join(dir, "in.png");
      const output = join(dir, "out.png");
      await sharp(buffer).rotate().png().toFile(input);
      this.child!.stdin.write(`${input}\t${output}\n`);
      const answer = await this.nextLine(this.options.timeoutMs ?? 180_000);
      if (answer !== "ok") throw new Error(`segmentation failed: ${answer}`);
      return await readFile(output);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  close() {
    this.child?.stdin.end();
    this.child?.kill();
    this.child = null;
  }
}

/** Runs rembg in its own process and returns an RGBA PNG. */
export async function segmentCar(buffer: Buffer, options: SegmenterOptions = {}): Promise<Buffer> {
  const python = options.python ?? process.env.AUTO_MODEL_IMAGES_PYTHON ?? "python3";
  const model = options.model ?? process.env.AUTO_MODEL_IMAGES_SEG_MODEL ?? "isnet-general-use";
  const dir = await mkdtemp(join(tmpdir(), "auto-model-seg-"));
  try {
    const input = join(dir, "in.png");
    const output = join(dir, "out.png");
    await sharp(buffer).rotate().png().toFile(input);
    await execFileAsync(python, ["-I", segmentScript(), input, output, model], {
      timeout: options.timeoutMs ?? 180_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface MaskQa {
  /** Car bounding box over the source, in source pixels. */
  box: { left: number; top: number; width: number; height: number };
  aspect: number;
  /** Share of the frame the car covers. */
  coverage: number;
  /** The car runs off the left, right or bottom edge of the photo. */
  cropped: boolean;
  croppedEdges: string;
  /** Opaque area outside the largest connected shape, removed (share of car area). */
  removedFragments: number;
  /** Share of semi-transparent pixels inside the box: high means a fuzzy, unsure mask. */
  softEdge: number;
}

// Clean the alpha: drop near-transparent haze, keep the car (largest
// connected shape and anything big attached to its outline), measure framing.
async function cleanMask(rgba: Buffer, width: number, height: number): Promise<{ data: Buffer; qa: MaskQa }> {
  const data = Buffer.from(rgba);
  const pixels = width * height;
  const solid = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const a = data[i * 4 + 3];
    if (a < 28) data[i * 4 + 3] = 0;
    else if (a > 96) solid[i] = 1;
  }

  // Connected components (4-neighbour) over the solid mask.
  const label = new Int32Array(pixels);
  const sizes: number[] = [0];
  const stack = new Int32Array(pixels);
  for (let start = 0; start < pixels; start++) {
    if (!solid[start] || label[start]) continue;
    const id = sizes.length;
    let size = 0;
    let top = 0;
    stack[top++] = start;
    label[start] = id;
    while (top > 0) {
      const index = stack[--top];
      size++;
      const x = index % width;
      const neighbours = [index - width, index + width, x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1];
      for (const next of neighbours) {
        if (next < 0 || next >= pixels || !solid[next] || label[next]) continue;
        label[next] = id;
        stack[top++] = next;
      }
    }
    sizes.push(size);
  }
  const largest = sizes.reduce((best, size, id) => (size > sizes[best] ? id : best), 0);
  const keepIds = new Set<number>();
  sizes.forEach((size, id) => {
    if (id && (id === largest || size >= sizes[largest] * 0.12)) keepIds.add(id);
  });

  // Fade everything that isn't the kept shapes (incl. soft pixels far from them).
  let removed = 0;
  let kept = 0;
  let left = width, right = -1, topEdge = height, bottom = -1;
  for (let i = 0; i < pixels; i++) {
    const id = label[i];
    if (id && !keepIds.has(id)) {
      removed++;
      data[i * 4 + 3] = 0;
      continue;
    }
    if (id) {
      kept++;
      const x = i % width;
      const y = (i - x) / width;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < topEdge) topEdge = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) throw new AutoModelImageInputError("no car found in the image");

  // Soft pixels outside the kept box are haze.
  let soft = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const a = data[i * 4 + 3];
      if (!a || solid[i]) continue;
      if (x < left - 3 || x > right + 3 || y < topEdge - 3 || y > bottom + 3) data[i * 4 + 3] = 0;
      else soft++;
    }
  }

  const boxWidth = right - left + 1;
  const boxHeight = bottom - topEdge + 1;
  const edgeShare = (fixed: "x" | "y", at: number, from: number, to: number) => {
    let count = 0;
    for (let v = from; v <= to; v++) {
      const i = fixed === "x" ? v * width + at : at * width + v;
      if (solid[i] && keepIds.has(label[i])) count++;
    }
    return count / Math.max(1, to - from + 1);
  };
  const edges: string[] = [];
  if (left <= 1 && edgeShare("x", 0, topEdge, bottom) > 0.04) edges.push("left");
  if (right >= width - 2 && edgeShare("x", width - 1, topEdge, bottom) > 0.04) edges.push("right");
  if (bottom >= height - 2 && edgeShare("y", height - 1, left, right) > 0.04) edges.push("bottom");
  if (topEdge <= 1 && edgeShare("y", 0, left, right) > 0.04) edges.push("top");

  return {
    data,
    qa: {
      box: { left, top: topEdge, width: boxWidth, height: boxHeight },
      aspect: Number((boxWidth / boxHeight).toFixed(3)),
      coverage: Number((kept / pixels).toFixed(3)),
      cropped: edges.length > 0,
      croppedEdges: edges.join(","),
      removedFragments: Number((removed / Math.max(1, kept)).toFixed(3)),
      softEdge: Number((soft / Math.max(1, boxWidth * boxHeight)).toFixed(3)),
    },
  };
}

export interface ProcessedAutoModelImage {
  cutout: Buffer;
  variants: Record<`${AutoModelImageWidth}`, { buffer: Buffer; width: number; height: number }>;
  qa: MaskQa;
  segmentation: string;
}

export interface ProcessOptions extends SegmenterOptions {
  worker?: SegmentWorker;
  /** Skip segmentation even without alpha (tests, already-clean studio PNGs). */
  forceKeepAlpha?: boolean;
}

/** Validated input → cleaned cut-out → 480/1200 WebP on the shared canvas. */
export async function processAutoModelImage(buffer: Buffer, options: ProcessOptions = {}): Promise<ProcessedAutoModelImage> {
  const input = await inspectInput(buffer);
  let rgbaSource: Buffer;
  let segmentation: string;
  if (input.hasUsableAlpha || options.forceKeepAlpha) {
    rgbaSource = await sharp(buffer).rotate().png().toBuffer();
    segmentation = "alpha-kept";
  } else {
    rgbaSource = options.worker ? await options.worker.segment(buffer) : await segmentCar(buffer, options);
    segmentation = `rembg:${options.model ?? process.env.AUTO_MODEL_IMAGES_SEG_MODEL ?? "isnet-general-use"}`;
  }

  // Work at ≤2400px wide: plenty for the 1200 variant, bounded memory.
  const { data, info } = await sharp(rgbaSource)
    .resize({ width: 2400, withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { data: cleaned, qa } = await cleanMask(data, info.width, info.height);
  const { box } = qa;
  const cutout = await sharp(cleaned, { raw: { width: info.width, height: info.height, channels: 4 } })
    .extract(box)
    .png()
    .toBuffer();

  const variants = {} as ProcessedAutoModelImage["variants"];
  for (const width of AUTO_MODEL_IMAGE_WIDTHS) {
    const height = Math.round(width / CANVAS_RATIO);
    const innerWidth = Math.round(width * (1 - 2 * MARGIN_X));
    const innerHeight = Math.round(height * (1 - MARGIN_TOP - MARGIN_BOTTOM));
    const scale = Math.min(innerWidth / box.width, innerHeight / box.height);
    const carWidth = Math.max(1, Math.round(box.width * scale));
    const carHeight = Math.max(1, Math.round(box.height * scale));
    const car = await sharp(cutout).resize(carWidth, carHeight, { kernel: "lanczos3" }).png().toBuffer();
    const left = Math.round((width - carWidth) / 2);
    // Wheels on one line: the car's lowest point sits on the bottom margin.
    const top = Math.round(height * (1 - MARGIN_BOTTOM)) - carHeight;
    const out = await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: car, left, top }])
      .webp({ quality: width > 600 ? 84 : 80, alphaQuality: 90, effort: 5, smartSubsample: true })
      .toBuffer();
    variants[`${width}`] = { buffer: out, width, height };
  }
  return { cutout, variants, qa, segmentation };
}

/** Framing checks a photo must pass to be published without review. */
export function judgeMask(qa: MaskQa): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (qa.cropped) reasons.push(`car cut by the photo edge (${qa.croppedEdges})`);
  // A 3/4 front view of a car is clearly wider than tall; a head-on or
  // tail-on shot is close to square.
  if (qa.aspect < 1.35) reasons.push(`too narrow for a 3/4 view (aspect ${qa.aspect})`);
  if (qa.aspect > 3.2) reasons.push(`too flat, likely a side view (aspect ${qa.aspect})`);
  if (qa.coverage < 0.08) reasons.push(`car too small in the frame (${qa.coverage})`);
  if (qa.removedFragments > 0.25) reasons.push(`mask had large extra shapes (${qa.removedFragments})`);
  if (qa.softEdge > 0.12) reasons.push(`uncertain mask edge (${qa.softEdge})`);
  return { ok: reasons.length === 0, reasons };
}

export async function writeDebugSheet(processed: ProcessedAutoModelImage, path: string) {
  const v = processed.variants["1200"];
  const light = await sharp({ create: { width: v.width, height: v.height, channels: 4, background: "#f8fafc" } })
    .composite([{ input: v.buffer }]).png().toBuffer();
  const dark = await sharp({ create: { width: v.width, height: v.height, channels: 4, background: "#0f172a" } })
    .composite([{ input: v.buffer }]).png().toBuffer();
  await writeFile(path, await sharp({ create: { width: v.width, height: v.height * 2, channels: 3, background: "#888" } })
    .composite([{ input: light, top: 0, left: 0 }, { input: dark, top: v.height, left: 0 }]).jpeg({ quality: 80 }).toBuffer());
}
