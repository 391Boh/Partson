// Persistent store for car-model photos: a manifest plus the WebP variants and
// the untouched originals, in one directory outside the release
// (AUTO_MODEL_IMAGES_DIR; production keeps it next to the releases so a deploy
// never loses it). No Firebase, no 1C: the shop reads one JSON file.
//
// Layout:
//   manifest.json            records by model key ("BMW::3er V E9x")
//   public/<name>.webp       served by /auto-model-images/<name>.webp
//   originals/<sha256>.<ext> source files, kept for re-processing
//   jobs/<id>.json           status of background imports started by the API
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const AUTO_MODEL_IMAGE_WIDTHS = [480, 800, 1200] as const;
export type AutoModelImageWidth = (typeof AUTO_MODEL_IMAGE_WIDTHS)[number];

export type AutoModelImageStatus = "published" | "review" | "rejected" | "unpublished";

export interface AutoModelImageSource {
  kind: "wikimedia" | "openverse" | "manual" | "import";
  /** Commons file title, upload name or manifest path. */
  title: string;
  pageUrl?: string;
  author?: string;
  license?: string;
  licenseUrl?: string;
  /** Commons categories that tied the photo to this generation. */
  categories?: string[];
}

export interface AutoModelImageVariant {
  file: string;
  width: number;
  height: number;
  bytes: number;
}

export interface AutoModelImageVersion {
  id: string;
  createdAt: string;
  createdBy: string;
  source: AutoModelImageSource;
  /** sha256 of the original bytes. */
  checksum: string;
  original: { file: string; width: number; height: number; format: string };
  /** 800 arrived later: versions made before it may lack it (see --backfill-variants). */
  variants: Record<"480" | "1200", AutoModelImageVariant> & { "800"?: AutoModelImageVariant };
  segmentation: string;
  confidence: "high" | "medium" | "low";
  reasons: string[];
  qa: Record<string, number | boolean | string>;
}

export interface AutoModelImageRecord {
  key: string;
  brand: string;
  model: string;
  status: AutoModelImageStatus;
  /** Set by an admin upload or approval: imports never replace it without --force. */
  manual: boolean;
  current: AutoModelImageVersion | null;
  /** Earlier versions, newest first, for rollback. */
  history: AutoModelImageVersion[];
  updatedAt: string;
  note?: string;
  /** Source files a person turned down for this model; imports skip them. */
  rejectedSources?: string[];
}

export interface AutoModelImageManifest {
  version: 1;
  updatedAt: string;
  records: Record<string, AutoModelImageRecord>;
}

const HISTORY_LIMIT = 5;

export const getAutoModelImagesDir = () =>
  process.env.AUTO_MODEL_IMAGES_DIR || join(/* turbopackIgnore: true */ process.cwd(), "data", "auto-model-images");

const manifestPath = (dir: string) => join(dir, "manifest.json");

export const PUBLIC_FILE_PATTERN = /^[a-z0-9-]{1,120}\.webp$/;

export const publicFilePath = (file: string, dir = getAutoModelImagesDir()) => {
  if (!PUBLIC_FILE_PATTERN.test(file)) throw new Error(`bad image file name: ${file}`);
  return join(dir, "public", file);
};

export const emptyManifest = (): AutoModelImageManifest => ({ version: 1, updatedAt: new Date(0).toISOString(), records: {} });

export async function readManifest(dir = getAutoModelImagesDir()): Promise<AutoModelImageManifest> {
  const text = await readFile(manifestPath(dir), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  if (!text) return emptyManifest();
  const data = JSON.parse(text) as AutoModelImageManifest;
  if (data.version !== 1 || typeof data.records !== "object") throw new Error("unknown auto model image manifest format");
  return data;
}

async function writeJsonAtomic(path: string, value: unknown) {
  const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 1)}\n`);
  await rename(tmp, path);
}

// One writer at a time across the CLI, the API and its jobs: a lock file
// created with O_EXCL, broken only when clearly stale.
const LOCK_STALE_MS = 2 * 60 * 1000;
async function withLock<T>(dir: string, task: () => Promise<T>): Promise<T> {
  await mkdir(dir, { recursive: true });
  const lock = join(dir, "manifest.lock");
  for (let attempt = 0; ; attempt++) {
    try {
      const handle = await open(lock, "wx");
      await handle.writeFile(String(process.pid));
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const info = await stat(lock).catch(() => null);
      if (info && Date.now() - info.mtimeMs > LOCK_STALE_MS) await rm(lock, { force: true });
      if (attempt > 200) throw new Error("auto model image manifest is locked");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  try {
    return await task();
  } finally {
    await rm(lock, { force: true });
  }
}

/** Read-modify-write of the manifest under the lock. */
export async function updateManifest<T>(
  change: (manifest: AutoModelImageManifest) => T | Promise<T>,
  dir = getAutoModelImagesDir()
): Promise<T> {
  return withLock(dir, async () => {
    const manifest = await readManifest(dir);
    const result = await change(manifest);
    manifest.updatedAt = new Date().toISOString();
    await writeJsonAtomic(manifestPath(dir), manifest);
    return result;
  });
}

export const sha256 = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex");

export async function saveOriginal(buffer: Buffer, format: string, dir = getAutoModelImagesDir()) {
  const checksum = sha256(buffer);
  const ext = format === "jpeg" ? "jpg" : format;
  const file = `${checksum}.${ext}`;
  await mkdir(join(dir, "originals"), { recursive: true });
  const path = join(dir, "originals", file);
  if (!(await stat(path).catch(() => null))) await writeFile(path, buffer);
  return { checksum, file };
}

export async function readOriginal(file: string, dir = getAutoModelImagesDir()) {
  if (!/^[a-f0-9]{64}\.(?:jpg|png|webp)$/.test(file)) throw new Error("bad original file name");
  return readFile(join(dir, "originals", file));
}

export async function savePublicFile(file: string, buffer: Buffer, dir = getAutoModelImagesDir()) {
  await mkdir(join(dir, "public"), { recursive: true });
  const path = publicFilePath(file, dir);
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, buffer);
  await rename(tmp, path);
}

/**
 * Puts a processed version on a record. A published, manual record is only
 * replaced with force; the previous current version goes to history.
 */
export function applyVersion(
  manifest: AutoModelImageManifest,
  input: { key: string; brand: string; model: string; version: AutoModelImageVersion; status: AutoModelImageStatus; manual: boolean; force?: boolean; note?: string }
): { applied: boolean; reason?: string } {
  const existing = manifest.records[input.key];
  if (existing?.manual && !input.manual && !input.force) return { applied: false, reason: "manual-protected" };
  if ((input.version.source.kind === "wikimedia" || input.version.source.kind === "openverse") && existing?.rejectedSources?.includes(input.version.source.title)) {
    return { applied: false, reason: "source rejected for this model" };
  }
  if (existing?.current?.checksum === input.version.checksum && existing.status === input.status) {
    return { applied: false, reason: "unchanged" };
  }
  const history = existing?.current ? [existing.current, ...existing.history] : existing?.history ?? [];
  manifest.records[input.key] = {
    key: input.key,
    brand: input.brand,
    model: input.model,
    status: input.status,
    manual: input.manual,
    current: input.version,
    history: history.slice(0, HISTORY_LIMIT),
    updatedAt: new Date().toISOString(),
    note: input.note,
    rejectedSources: existing?.rejectedSources,
  };
  return { applied: true };
}

/** Brings back the newest history entry (or the one with versionId). */
export function rollbackRecord(record: AutoModelImageRecord, versionId?: string) {
  const index = versionId ? record.history.findIndex((entry) => entry.id === versionId) : 0;
  const target = record.history[index];
  if (!target) return false;
  const rest = record.history.filter((_, i) => i !== index);
  record.history = (record.current ? [record.current, ...rest] : rest).slice(0, HISTORY_LIMIT);
  record.current = target;
  record.status = "published";
  record.updatedAt = new Date().toISOString();
  return true;
}

// ── Background jobs (API-triggered imports run as a separate process) ──
export interface AutoModelImageJob {
  id: string;
  status: "queued" | "running" | "done" | "failed";
  args: string[];
  startedBy: string;
  createdAt: string;
  updatedAt: string;
  pid?: number;
  summary?: Record<string, number>;
  error?: string;
}

export const JOB_ID_PATTERN = /^[a-z0-9-]{8,40}$/;

export async function writeJob(job: AutoModelImageJob, dir = getAutoModelImagesDir()) {
  await mkdir(join(dir, "jobs"), { recursive: true });
  await writeJsonAtomic(join(dir, "jobs", `${job.id}.json`), job);
}

export async function readJob(id: string, dir = getAutoModelImagesDir()): Promise<AutoModelImageJob | null> {
  if (!JOB_ID_PATTERN.test(id)) return null;
  const text = await readFile(join(dir, "jobs", `${id}.json`), "utf8").catch(() => "");
  return text ? (JSON.parse(text) as AutoModelImageJob) : null;
}
