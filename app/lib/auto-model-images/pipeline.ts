// The import pipeline shared by `npm run auto:images` and the admin API:
// candidate lookup, download, processing, framing checks and publication.
// A version is only written after both WebP sizes are on disk, and a failed
// run never touches the record that is already published.
import { buildAutoModelKey } from "app/lib/auto-model-keys";
import { parseAutoModelName, type ParsedAutoModelName } from "app/lib/auto-model-images/model-name";
import {
  judgeMask,
  processAutoModelImage,
  type ProcessOptions,
  type ProcessedAutoModelImage,
} from "app/lib/auto-model-images/process";
import {
  applyVersion,
  AUTO_MODEL_IMAGE_WIDTHS,
  getAutoModelImagesDir,
  saveOriginal,
  savePublicFile,
  updateManifest,
  type AutoModelImageSource,
  type AutoModelImageStatus,
  type AutoModelImageVersion,
} from "app/lib/auto-model-images/store";
import { findOpenverseCandidates, OpenverseClient } from "app/lib/auto-model-images/openverse";
import { CommonsClient, findCommonsCandidates, type CommonsCandidate } from "app/lib/auto-model-images/wikimedia";
import { buildPlainSeoSlug } from "app/lib/seo-slug";

export interface ImportTarget {
  brand: string;
  model: string;
  yearFrom: number | null;
  yearTo: number | null;
  singleGeneration?: boolean;
}

export interface ImportContext {
  dir?: string;
  client?: CommonsClient;
  /** Where candidates come from; Openverse results always go to review. */
  source?: "commons" | "openverse";
  openverse?: OpenverseClient;
  process?: ProcessOptions;
  force?: boolean;
  dryRun?: boolean;
  actor?: string;
  /** Source files already given to another model this run (title -> key). */
  usedSources?: Map<string, { key: string; parsed: ParsedAutoModelName }>;
  /** Candidates to try per model before giving up. */
  maxAttempts?: number;
  /** Commons files a person rejected for this model. */
  excludeSources?: string[];
}

export interface ImportResult {
  key: string;
  brand: string;
  model: string;
  outcome: "published" | "review" | "no-candidate" | "failed" | "skipped" | "dry-run";
  confidence?: string;
  source?: string;
  license?: string;
  author?: string;
  reasons: string[];
  qa?: Record<string, unknown>;
  files?: string[];
}

const fileStem = (brand: string, model: string) =>
  `${buildPlainSeoSlug(brand)}-${buildPlainSeoSlug(model)}`.replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").slice(0, 90).replace(/-$/, "");

/** Writes original + both variants, then records the version under the manifest lock. */
export async function storeProcessedVersion(input: {
  target: ImportTarget;
  original: Buffer;
  originalFormat: string;
  originalSize: { width: number; height: number };
  processed: ProcessedAutoModelImage;
  source: AutoModelImageSource;
  status: AutoModelImageStatus;
  confidence: AutoModelImageVersion["confidence"];
  reasons: string[];
  manual: boolean;
  force?: boolean;
  actor: string;
  dir?: string;
}) {
  const dir = input.dir ?? getAutoModelImagesDir();
  const key = buildAutoModelKey(input.target.brand, input.target.model);
  const { checksum, file: originalFile } = await saveOriginal(input.original, input.originalFormat, dir);
  const stem = fileStem(input.target.brand, input.target.model);
  const id = checksum.slice(0, 10);
  const variants = {} as AutoModelImageVersion["variants"];
  for (const width of AUTO_MODEL_IMAGE_WIDTHS) {
    const variant = input.processed.variants[`${width}`];
    const file = `${stem}-${id}-${width}.webp`;
    await savePublicFile(file, variant.buffer, dir);
    variants[`${width}`] = { file, width: variant.width, height: variant.height, bytes: variant.buffer.length };
  }
  const version: AutoModelImageVersion = {
    id,
    createdAt: new Date().toISOString(),
    createdBy: input.actor,
    source: input.source,
    checksum,
    original: { file: originalFile, width: input.originalSize.width, height: input.originalSize.height, format: input.originalFormat },
    variants,
    segmentation: input.processed.segmentation,
    confidence: input.confidence,
    reasons: input.reasons,
    qa: { ...input.processed.qa, box: JSON.stringify(input.processed.qa.box) },
  };
  const applied = await updateManifest(
    (manifest) =>
      applyVersion(manifest, {
        key,
        brand: input.target.brand,
        model: input.target.model,
        version,
        status: input.status,
        manual: input.manual,
        force: input.force,
      }),
    dir
  );
  return { key, version, applied };
}

const sourceFromCandidate = (candidate: CommonsCandidate): AutoModelImageSource => ({
  kind: candidate.title.startsWith("openverse:") ? "openverse" : "wikimedia",
  title: candidate.title,
  pageUrl: candidate.pageUrl,
  author: candidate.author,
  license: candidate.license,
  licenseUrl: candidate.licenseUrl,
  categories: candidate.categories.slice(0, 12),
});

/** Finds, checks and stores the best Commons photo for one model. */
export async function importFromCommons(target: ImportTarget, context: ImportContext): Promise<ImportResult> {
  const key = buildAutoModelKey(target.brand, target.model);
  const parsed = parseAutoModelName(target.model);
  const base: ImportResult = { key, brand: target.brand, model: target.model, outcome: "no-candidate", reasons: [] };
  const openverse = context.source === "openverse" ? context.openverse ?? new OpenverseClient() : null;
  const client = openverse ?? context.client ?? new CommonsClient();
  let candidates: CommonsCandidate[];
  try {
    candidates = openverse
      ? await findOpenverseCandidates(openverse, { brand: target.brand, model: target.model, parsed, yearFrom: target.yearFrom, yearTo: target.yearTo }, 6)
      : await findCommonsCandidates(client as CommonsClient, { brand: target.brand, model: target.model, parsed, yearFrom: target.yearFrom, yearTo: target.yearTo, singleGeneration: target.singleGeneration }, 6);
  } catch (error) {
    if (error instanceof Error && error.name === "OpenverseQuotaError") throw error;
    return { ...base, outcome: "failed", reasons: [`source unavailable: ${(error as Error).message}`] };
  }
  if (!parsed.generationRoman && !parsed.chassis.length) base.reasons.push("label names no generation or chassis");
  if (!candidates.length) return { ...base, reasons: [...base.reasons, "no licensed photo matched this generation"] };
  if (context.dryRun) {
    const top = candidates[0];
    return { ...base, outcome: "dry-run", confidence: top.confidence, source: top.pageUrl, license: top.license, author: top.author, reasons: [...base.reasons, ...top.reasons] };
  }

  let fallback: { candidate: CommonsCandidate; original: Buffer; processed: ProcessedAutoModelImage; reasons: string[]; ok: boolean } | null = null;
  const excluded = new Set(context.excludeSources ?? []);
  const attempts = candidates.filter((candidate) => !excluded.has(candidate.title)).slice(0, context.maxAttempts ?? 3);
  for (const candidate of attempts) {
    const shared = context.usedSources?.get(candidate.title);
    if (shared && shared.key !== key) {
      const sameCar = shared.parsed.base === parsed.base && shared.parsed.generation === parsed.generation && shared.parsed.facelift === parsed.facelift;
      if (!sameCar) continue; // one photo must not stand for two generations
    }
    let original: Buffer;
    let processed: ProcessedAutoModelImage;
    try {
      original = await client.download(candidate.url);
      processed = await processAutoModelImage(original, context.process);
    } catch (error) {
      base.reasons.push(`${candidate.title}: ${(error as Error).message}`);
      continue;
    }
    const judged = judgeMask(processed.qa);
    const reasons = [...candidate.reasons, ...judged.reasons];
    if (judged.ok && candidate.confidence === "high") {
      const stored = await storeProcessedVersion({
        target,
        original,
        originalFormat: "jpeg",
        originalSize: { width: candidate.width, height: candidate.height },
        processed,
        source: sourceFromCandidate(candidate),
        status: "published",
        confidence: candidate.confidence,
        reasons,
        manual: false,
        force: context.force,
        actor: context.actor ?? "import",
        dir: context.dir,
      });
      context.usedSources?.set(candidate.title, { key, parsed });
      if (!stored.applied.applied) {
        return { ...base, outcome: "skipped", reasons: [stored.applied.reason ?? "not applied"] };
      }
      return {
        ...base,
        outcome: "published",
        confidence: candidate.confidence,
        source: candidate.pageUrl,
        license: candidate.license,
        author: candidate.author,
        reasons,
        qa: processed.qa as unknown as Record<string, unknown>,
        files: Object.values(stored.version.variants).map((variant) => variant.file),
      };
    }
    // For review keep the first candidate whose cut-out passed the framing checks.
    if (!fallback || (!fallback.ok && judged.ok)) fallback = { candidate, original, processed, reasons, ok: judged.ok };
    if (openverse && judged.ok) break;
  }

  if (!fallback) return { ...base, outcome: "failed", reasons: base.reasons.length ? base.reasons : ["every candidate failed"] };
  // Best effort kept for a person to judge; never shown on the site.
  const stored = await storeProcessedVersion({
    target,
    original: fallback.original,
    originalFormat: "jpeg",
    originalSize: { width: fallback.candidate.width, height: fallback.candidate.height },
    processed: fallback.processed,
    source: sourceFromCandidate(fallback.candidate),
    status: "review",
    confidence: fallback.candidate.confidence,
    reasons: fallback.reasons,
    manual: false,
    force: context.force,
    actor: context.actor ?? "import",
    dir: context.dir,
  });
  return {
    ...base,
    outcome: stored.applied.applied ? "review" : "skipped",
    confidence: fallback.candidate.confidence,
    source: fallback.candidate.pageUrl,
    license: fallback.candidate.license,
    author: fallback.candidate.author,
    reasons: stored.applied.applied ? fallback.reasons : [stored.applied.reason ?? "not applied"],
    qa: fallback.processed.qa as unknown as Record<string, unknown>,
  };
}

/** An owner-supplied file (CSV/JSON manifest or admin upload). */
export async function importOwnFile(
  target: ImportTarget,
  buffer: Buffer,
  source: AutoModelImageSource,
  context: ImportContext & { publish?: boolean }
): Promise<ImportResult> {
  const key = buildAutoModelKey(target.brand, target.model);
  const processed = await processAutoModelImage(buffer, context.process);
  const judged = judgeMask(processed.qa);
  const { default: sharp } = await import("sharp");
  const meta = await sharp(buffer).metadata();
  const status: AutoModelImageStatus = judged.ok && context.publish !== false ? "published" : "review";
  const stored = await storeProcessedVersion({
    target,
    original: buffer,
    originalFormat: meta.format ?? "jpeg",
    originalSize: { width: meta.width ?? 0, height: meta.height ?? 0 },
    processed,
    source,
    status,
    confidence: "high",
    reasons: judged.reasons,
    manual: true,
    force: true,
    actor: context.actor ?? "import",
    dir: context.dir,
  });
  return {
    key,
    brand: target.brand,
    model: target.model,
    outcome: stored.applied.applied ? status : "skipped",
    reasons: stored.applied.applied ? judged.reasons : [stored.applied.reason ?? "not applied"],
    qa: processed.qa as unknown as Record<string, unknown>,
    files: Object.values(stored.version.variants).map((variant) => variant.file),
  };
}
