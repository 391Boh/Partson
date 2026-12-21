// Bulk import of car-model photos.
//
//   npm run auto:images -- --brand=BMW --dry-run
//   npm run auto:images -- --missing
//   npm run auto:images -- --brand=VOLKSWAGEN --model="Golf VII" --force
//   npm run auto:images -- --manifest=data/auto-model-images.example.csv
//
// Models: only those with at least one product — the verified keys of the
// auto-model snapshot (.cache/auto-model-sitemap.json, written by
// generate:auto-model-sitemap; --models-from=<path> to point elsewhere).
// Years for generation matching come from the public brand pages (cached
// HTML, no 1C call) or, with --years-from-1c, from one getauto per brand.
// Source: Wikimedia Commons (see app/lib/auto-model-images/wikimedia.ts).
// Segmentation: rembg in a separate Python process (AUTO_MODEL_IMAGES_PYTHON).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { carBrands } from "app/components/carBrands";
import { buildAutoModelPath, buildAutoBrandPath } from "app/lib/catalog-links";
import { buildAutoModelKey, splitAutoModelKey } from "app/lib/auto-model-keys";
import { parseAutoModelName, type ParsedAutoModelName } from "app/lib/auto-model-images/model-name";
import { importFromCommons, importOwnFile, type ImportResult, type ImportTarget } from "app/lib/auto-model-images/pipeline";
import { SegmentWorker, AutoModelImageInputError, judgeMask, processAutoModelImage } from "app/lib/auto-model-images/process";
import { getAutoModelImagesDir, readManifest, readOriginal } from "app/lib/auto-model-images/store";
import { OpenverseClient, OpenverseQuotaError } from "app/lib/auto-model-images/openverse";
import { CommonsClient } from "app/lib/auto-model-images/wikimedia";

type Args = {
  dryRun: boolean;
  brands: string[];
  model: string | null;
  missing: boolean;
  /** Re-run models whose photo a person rejected, skipping the rejected files. */
  retryRejected: boolean;
  /** commons (default) or openverse: Flickr photos for models still without one, always to review. */
  source: "commons" | "openverse";
  limit: number;
  resume: boolean;
  force: boolean;
  report: string | null;
  manifest: string | null;
  modelsFrom: string;
  yearsFrom1c: boolean;
  jobId: string | null;
  /** Adds missing size variants to current versions from their 1200 file. */
  backfillVariants: boolean;
  /** Cuts the stored originals of records in this status again (AUTO_MODEL_IMAGES_SEG_MODEL), in place. */
  recut: "review" | "rejected" | null;
  /** Limits --recut to these keys ("|"-separated). */
  keys: string[];
  /** Visual review: keys (separated by "|") whose current photo is turned down. */
  reject: string[];
  approve: string[];
  reason: string | null;
  /** Admin upload: a file already in the store's originals/. */
  original: string | null;
  author: string | null;
  license: string | null;
  actor: string | null;
};

const parseArgs = (argv: string[]): Args => {
  const value = (name: string) => {
    const prefix = `--${name}=`;
    const hit = argv.find((arg) => arg.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : null;
  };
  const flag = (name: string) => argv.includes(`--${name}`);
  return {
    dryRun: flag("dry-run"),
    brands: (value("brand") ?? "").split(",").map((brand) => brand.trim().toUpperCase()).filter(Boolean),
    model: value("model"),
    missing: flag("missing"),
    retryRejected: flag("retry-rejected"),
    source: value("source") === "openverse" ? "openverse" : "commons",
    limit: Number(value("limit")) || Infinity,
    resume: flag("resume"),
    force: flag("force"),
    report: value("report"),
    manifest: value("manifest"),
    modelsFrom: value("models-from") ?? process.env.AUTO_MODEL_SITEMAP_SNAPSHOT_PATH ?? join(process.cwd(), ".cache", "auto-model-sitemap.json"),
    yearsFrom1c: flag("years-from-1c"),
    jobId: value("job"),
    backfillVariants: flag("backfill-variants"),
    keys: (value("keys") ?? "").split("|").map((key) => key.trim()).filter(Boolean),
    recut: value("recut") === "review" || value("recut") === "rejected" ? (value("recut") as "review" | "rejected") : null,
    reject: (value("reject") ?? "").split("|").map((key) => key.trim()).filter(Boolean),
    approve: (value("approve") ?? "").split("|").map((key) => key.trim()).filter(Boolean),
    reason: value("reason"),
    original: value("original"),
    author: value("author"),
    license: value("license"),
    actor: value("actor"),
  };
};

// Model years come from the public /auto/<brand> page. Not SITE_URL: a local
// .env.local points it at a placeholder, which silently drops every year.
const SITE_URL = (process.env.AUTO_MODEL_IMAGES_SITE_URL || "https://partson.shop").replace(/\/$/, "");

// The brand page carries every model with its years in its RSC payload.
async function yearsFromSite(brand: string): Promise<Map<string, { yearFrom: number | null; yearTo: number | null }>> {
  const years = new Map<string, { yearFrom: number | null; yearTo: number | null }>();
  try {
    const response = await fetch(`${SITE_URL}${buildAutoBrandPath(brand)}`, {
      headers: { "user-agent": "PartsON-model-images-import/1.0" },
      signal: AbortSignal.timeout(30_000),
    });
    const text = (await response.text()).replace(/\\"/g, '"');
    for (const match of text.matchAll(/\{"name":"((?:[^"\\]|\\.)+)","yearFrom":(null|\d+),"yearTo":(null|\d+)\}/g)) {
      years.set(match[1], { yearFrom: match[2] === "null" ? null : Number(match[2]), yearTo: match[3] === "null" ? null : Number(match[3]) });
    }
  } catch {
    // years only sharpen the match; a missing page leaves them null
  }
  return years;
}

async function yearsFrom1C(brand: string) {
  const { fetchBrandModels } = await import("app/lib/auto-seo");
  const years = new Map<string, { yearFrom: number | null; yearTo: number | null }>();
  const data = await fetchBrandModels(brand).catch(() => null);
  for (const model of data?.models ?? []) years.set(model.name, { yearFrom: model.yearFrom, yearTo: model.yearTo });
  return years;
}

async function loadTargets(args: Args): Promise<{ targets: ImportTarget[]; collisions: string[][]; total: number }> {
  const text = await readFile(args.modelsFrom, "utf8").catch(() => "");
  if (!text) throw new Error(`no model snapshot at ${args.modelsFrom} (run generate:auto-model-sitemap or pass --models-from)`);
  const snapshot = JSON.parse(text) as { verifiedKeys?: string[] };
  const keys = (snapshot.verifiedKeys ?? []).filter((key) => typeof key === "string");
  const known = new Set(carBrands.map((brand) => brand.name));
  const pairs = keys.map(splitAutoModelKey).filter((pair): pair is { brand: string; model: string } => Boolean(pair && known.has(pair.brand)));

  // Two 1C names that land on one URL would share a page and a photo.
  const byPath = new Map<string, string[]>();
  for (const pair of pairs) {
    const path = buildAutoModelPath(pair.brand, pair.model);
    byPath.set(path, [...(byPath.get(path) ?? []), buildAutoModelKey(pair.brand, pair.model)]);
  }
  const collisions = [...byPath.values()].filter((group) => group.length > 1);

  const selected = pairs.filter((pair) =>
    (!args.brands.length || args.brands.includes(pair.brand.toUpperCase())) &&
    (!args.model || pair.model === args.model)
  );
  const brands = [...new Set(selected.map((pair) => pair.brand))];
  const yearMaps = new Map<string, Map<string, { yearFrom: number | null; yearTo: number | null }>>();
  for (const brand of brands) yearMaps.set(brand, args.yearsFrom1c ? await yearsFrom1C(brand) : await yearsFromSite(brand));
  // A family is single-generation when neither 1C's full list for the make
  // nor the product snapshot names another generation of it.
  const familyGenerations = new Map<string, Set<string>>();
  const noteGeneration = (brand: string, model: string) => {
    const parsed = parseAutoModelName(model);
    const family = `${brand}::${parsed.base.toLowerCase()}`;
    familyGenerations.set(family, (familyGenerations.get(family) ?? new Set()).add(`${parsed.generation ?? 0}/${parsed.chassis.join("/")}`));
  };
  for (const pair of pairs) noteGeneration(pair.brand, pair.model);
  for (const [brand, years] of yearMaps) for (const model of years.keys()) noteGeneration(brand, model);
  const targets = selected.map((pair) => {
    const parsed = parseAutoModelName(pair.model);
    const generations = familyGenerations.get(`${pair.brand}::${parsed.base.toLowerCase()}`);
    return {
      ...pair,
      ...(yearMaps.get(pair.brand)?.get(pair.model) ?? { yearFrom: null, yearTo: null }),
      singleGeneration: Boolean(generations && generations.size === 1 && (parsed.generation ?? 1) === 1 && !parsed.chassis.length),
    };
  });
  return { targets, collisions, total: pairs.length };
}

// ── own files: CSV (brand,model,file,source_url,author,license,note) or JSON array ──
type ManifestRow = { brand: string; model: string; file: string; source_url?: string; author?: string; license?: string; note?: string };

const parseCsv = (text: string): ManifestRow[] => {
  const rows: string[][] = [];
  let field = "", row: string[] = [], quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((cell) => cell.trim())) rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field || row.length) { row.push(field); if (row.some((cell) => cell.trim())) rows.push(row); }
  const [header, ...body] = rows;
  const names = header.map((name) => name.trim().toLowerCase());
  return body.map((cells) => Object.fromEntries(names.map((name, index) => [name, (cells[index] ?? "").trim()])) as ManifestRow);
};

async function importManifest(args: Args, report: ImportResult[]) {
  const path = resolve(args.manifest!);
  const text = await readFile(path, "utf8");
  const rows: ManifestRow[] = path.endsWith(".json") ? JSON.parse(text) : parseCsv(text);
  const worker = new SegmentWorker();
  try {
    for (const row of rows.slice(0, args.limit)) {
      const brand = row.brand?.toUpperCase();
      const known = carBrands.find((item) => item.name === brand);
      const key = buildAutoModelKey(brand ?? "", row.model ?? "");
      if (!known || !row.model || !row.file) {
        report.push({ key, brand: brand ?? "", model: row.model ?? "", outcome: "failed", reasons: ["brand, model and file are required; brand must be a catalog make"] });
        continue;
      }
      const filePath = isAbsolute(row.file) ? row.file : resolve(dirname(path), row.file);
      if (args.dryRun) {
        report.push({ key, brand, model: row.model, outcome: "dry-run", reasons: [`would import ${filePath}`] });
        continue;
      }
      try {
        const buffer = await readFile(filePath);
        report.push(await importOwnFile({ brand, model: row.model, yearFrom: null, yearTo: null }, buffer, {
          kind: "import",
          title: row.file,
          pageUrl: row.source_url || undefined,
          author: row.author || undefined,
          license: row.license || undefined,
        }, { process: { worker }, actor: "manifest", force: true }));
      } catch (error) {
        report.push({ key, brand, model: row.model, outcome: "failed", reasons: [error instanceof AutoModelImageInputError ? `invalid file: ${error.message}` : (error as Error).message] });
      }
    }
  } finally {
    worker.close();
  }
}

const csvCell = (value: unknown) => {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

async function writeReport(path: string, report: ImportResult[], extra: Record<string, unknown>) {
  await mkdir(dirname(path), { recursive: true });
  const counts: Record<string, number> = {};
  for (const row of report) counts[row.outcome] = (counts[row.outcome] ?? 0) + 1;
  await writeFile(`${path}.json`, JSON.stringify({ createdAt: new Date().toISOString(), counts, ...extra, results: report }, null, 1));
  const header = ["key", "brand", "model", "outcome", "confidence", "license", "author", "source", "reasons"];
  const lines = [header.join(","), ...report.map((row) => [row.key, row.brand, row.model, row.outcome, row.confidence, row.license, row.author, row.source, row.reasons.join("; ")].map(csvCell).join(","))];
  await writeFile(`${path}.csv`, `${lines.join("\n")}\n`);
  return counts;
}

async function updateJob(jobId: string | null, patch: Record<string, unknown>) {
  if (!jobId) return;
  const { readJob, writeJob } = await import("app/lib/auto-model-images/store");
  const job = await readJob(jobId);
  if (job) await writeJob({ ...job, ...patch, updatedAt: new Date().toISOString() } as typeof job);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = getAutoModelImagesDir();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const reportBase = args.report ?? join(dir, "reports", `import-${stamp}`);
  const report: ImportResult[] = [];
  await updateJob(args.jobId, { status: "running", pid: process.pid });

  try {
    if (args.backfillVariants) {
      const { readManifest, updateManifest, savePublicFile, publicFilePath, AUTO_MODEL_IMAGE_WIDTHS } = await import("app/lib/auto-model-images/store");
      const sharp = (await import("sharp")).default;
      const { readFile } = await import("node:fs/promises");
      const made = new Map<string, Record<string, { file: string; width: number; height: number; bytes: number }>>();
      for (const [key, record] of Object.entries((await readManifest()).records)) {
        const current = record.current;
        const large = current?.variants["1200"];
        if (!current || !large?.file) continue;
        const missing = AUTO_MODEL_IMAGE_WIDTHS.filter((width) => !(current.variants as Record<string, unknown>)[`${width}`]);
        if (!missing.length) continue;
        const source = await readFile(publicFilePath(large.file)).catch(() => null);
        if (!source) continue;
        const added: Record<string, { file: string; width: number; height: number; bytes: number }> = {};
        for (const width of missing) {
          const height = Math.round((width * large.height) / large.width);
          const buffer = await sharp(source).resize(width, height, { kernel: "lanczos3" }).webp({ quality: 84, alphaQuality: 90, effort: 5, smartSubsample: true }).toBuffer();
          const file = large.file.replace(/-1200\.webp$/, `-${width}.webp`);
          await savePublicFile(file, buffer);
          added[`${width}`] = { file, width, height, bytes: buffer.length };
        }
        made.set(`${key} ${current.id}`, added);
      }
      await updateManifest((manifest) => {
        for (const [tag, added] of made) {
          const [key, id] = [tag.slice(0, tag.lastIndexOf(" ")), tag.slice(tag.lastIndexOf(" ") + 1)];
          const current = manifest.records[key]?.current;
          if (current?.id === id) Object.assign(current.variants, added);
        }
      });
      console.log(JSON.stringify({ backfilled: made.size }));
      return;
    }
    if (args.recut) {
      // Same original, same file names: only the cut-out changes. Never touches published records.
      const { updateManifest, savePublicFile } = await import("app/lib/auto-model-images/store");
      const keys = Object.values((await readManifest()).records)
        .filter((record) => record.status === args.recut && record.current && !record.manual && (!args.brands.length || args.brands.includes(record.brand.toUpperCase())) && (!args.keys.length || args.keys.includes(record.key)))
        .map((record) => ({ key: record.key, brand: record.brand, model: record.model, id: record.current!.id, original: record.current!.original.file, source: record.current!.source }))
        .slice(0, args.limit);
      const worker = new SegmentWorker();
      let done = 0;
      try {
        for (const item of keys) {
          const started = Date.now();
          try {
            const original = await readOriginal(item.original);
            const processed = await processAutoModelImage(original, { worker });
            const judged = judgeMask(processed.qa);
            const variants: Record<string, { file: string; width: number; height: number; bytes: number }> = {};
            const stem = (await readManifest()).records[item.key]?.current?.variants["1200"].file.replace(/-1200\.webp$/, "");
            if (!stem) continue;
            for (const [width, variant] of Object.entries(processed.variants)) {
              const file = `${stem}-${width}.webp`;
              await savePublicFile(file, variant.buffer);
              variants[width] = { file, width: variant.width, height: variant.height, bytes: variant.buffer.length };
            }
            await updateManifest((manifest) => {
              const current = manifest.records[item.key]?.current;
              if (!current || current.id !== item.id) return;
              Object.assign(current.variants, variants);
              current.segmentation = processed.segmentation;
              current.qa = { ...processed.qa, box: JSON.stringify(processed.qa.box) };
              current.reasons = [...current.reasons.filter((reason) => !/^(?:car cut|too narrow|too flat|car too small|mask had|uncertain mask)/.test(reason)), ...judged.reasons];
            });
            done++;
            console.log(`[${done}/${keys.length}] ${item.key} -> recut ${judged.ok ? "ok" : judged.reasons.join("; ")} ${((Date.now() - started) / 1000).toFixed(1)}s`);
          } catch (error) {
            console.log(`${item.key} -> failed ${(error as Error).message}`);
          }
        }
      } finally {
        worker.close();
      }
      console.log(JSON.stringify({ recut: done }));
      return;
    }
    if (args.approve.length) {
      // Manual review of "review" records: a person checked the photo is this generation.
      const { updateManifest } = await import("app/lib/auto-model-images/store");
      const changed = await updateManifest((manifest) => args.approve.filter((key) => {
        const record = manifest.records[key];
        if (!record?.current || record.status !== "review") return false;
        record.status = "published";
        record.note = `approved on review${args.reason ? `: ${args.reason}` : ""}`;
        record.updatedAt = new Date().toISOString();
        return true;
      }));
      console.log(JSON.stringify({ approved: changed.length, unknown: args.approve.filter((key) => !changed.includes(key)) }));
      return;
    }
    if (args.reject.length) {
      const { updateManifest } = await import("app/lib/auto-model-images/store");
      const changed = await updateManifest((manifest) => args.reject.filter((key) => {
        const record = manifest.records[key];
        if (!record?.current) return false;
        record.status = "rejected";
        record.note = `rejected on review${args.reason ? `: ${args.reason}` : ""}`;
        if (record.current.source.kind === "wikimedia" || record.current.source.kind === "openverse") record.rejectedSources = [...new Set([...(record.rejectedSources ?? []), record.current.source.title])];
        record.updatedAt = new Date().toISOString();
        return true;
      }));
      console.log(JSON.stringify({ rejected: changed.length, unknown: args.reject.filter((key) => !changed.includes(key)) }));
      return;
    }
    if (args.original) {
      const brand = args.brands[0];
      if (!brand || !args.model || !carBrands.some((item) => item.name === brand)) throw new Error("--original needs --brand and --model");
      const worker = new SegmentWorker();
      try {
        const buffer = await readOriginal(args.original);
        report.push(await importOwnFile({ brand, model: args.model, yearFrom: null, yearTo: null }, buffer, {
          kind: "manual",
          title: args.original,
          author: args.author ?? undefined,
          license: args.license ?? undefined,
        }, { process: { worker }, actor: args.actor ?? "upload", force: true }));
      } finally {
        worker.close();
      }
      const counts = await writeReport(reportBase, report, { mode: "upload" });
      console.log(JSON.stringify({ counts, report: `${reportBase}.json` }));
      await updateJob(args.jobId, { status: "done", summary: counts });
      return;
    }
    if (args.manifest) {
      await importManifest(args, report);
      const counts = await writeReport(reportBase, report, { mode: "manifest", manifest: args.manifest });
      console.log(JSON.stringify({ counts, report: `${reportBase}.json` }));
      await updateJob(args.jobId, { status: "done", summary: counts });
      return;
    }

    const { targets, collisions, total } = await loadTargets(args);
    console.log(`models with products: ${total}; selected: ${targets.length}; URL collisions: ${collisions.length}`);
    for (const group of collisions) console.log(`  collision: ${group.join(" | ")}`);

    const manifest = await readManifest(dir);
    // One progress file per selection, so parallel runs over different makes
    // never overwrite each other's resume state.
    const selection = [args.brands.join("_"), args.model ?? ""].filter(Boolean).join("-").replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 80);
    const statePath = join(dir, `import-state${args.source === "openverse" ? "-openverse" : ""}${selection ? `-${selection}` : ""}.json`);
    const done = new Set<string>(args.resume ? JSON.parse(await readFile(statePath, "utf8").catch(() => "[]")) : []);
    const usedSources = new Map<string, { key: string; parsed: ParsedAutoModelName }>();
    for (const record of Object.values(manifest.records)) {
      if (record.current?.source.kind === "wikimedia" || record.current?.source.kind === "openverse") usedSources.set(record.current.source.title, { key: record.key, parsed: parseAutoModelName(record.model) });
    }

    const client = new CommonsClient({ cacheDir: join(dir, "cache", "commons"), delayMs: 300 });
    // Registered app credentials: a JSON file ({client_id, client_secret}) named by env, never in the repo.
    const openverseCredentials = args.source === "openverse" && process.env.AUTO_MODEL_IMAGES_OPENVERSE_CREDENTIALS
      ? (JSON.parse(await readFile(process.env.AUTO_MODEL_IMAGES_OPENVERSE_CREDENTIALS, "utf8")) as { client_id?: string; client_secret?: string })
      : {};
    const openverse = args.source === "openverse"
      ? new OpenverseClient({ cacheDir: join(dir, "cache", "openverse"), clientId: openverseCredentials.client_id, clientSecret: openverseCredentials.client_secret, delayMs: openverseCredentials.client_id ? 700 : 1500 })
      : undefined;
    const worker = new SegmentWorker();
    let processed = 0;
    try {
      for (const target of targets) {
        if (processed >= args.limit) break;
        const key = buildAutoModelKey(target.brand, target.model);
        const record = manifest.records[key];
        if (done.has(key)) continue;
        if (record?.manual && !args.force) {
          report.push({ key, brand: target.brand, model: target.model, outcome: "skipped", reasons: ["manual photo is protected (use --force)"] });
          continue;
        }
        if (openverse) {
          // Only models no person has passed: no photo, or a Commons pick left in review or rejected.
          if (record?.status === "published" || (record?.current?.source.kind === "openverse" && !args.force)) {
            report.push({ key, brand: target.brand, model: target.model, outcome: "skipped", reasons: [`already ${record.status}${record.status === "published" ? "" : " from openverse"}`] });
            continue;
          }
        } else if (args.retryRejected && record?.status !== "rejected") continue;
        const retrying = args.retryRejected && record?.status === "rejected";
        if (!openverse && args.missing && record && record.status !== "unpublished" && !retrying) {
          report.push({ key, brand: target.brand, model: target.model, outcome: "skipped", reasons: [`already ${record.status}`] });
          continue;
        }
        if (!openverse && !args.missing && !args.force && record?.status === "published") {
          report.push({ key, brand: target.brand, model: target.model, outcome: "skipped", reasons: ["already published (use --force to replace)"] });
          continue;
        }
        processed++;
        const started = Date.now();
        let result: ImportResult;
        try {
          result = await importFromCommons(target, { client, source: args.source, openverse, process: { worker }, force: args.force || retrying || Boolean(openverse), dryRun: args.dryRun, usedSources, excludeSources: record?.rejectedSources, maxAttempts: retrying || openverse ? 4 : 3, actor: args.jobId ? `job:${args.jobId}` : "cli" });
        } catch (error) {
          if (!(error instanceof OpenverseQuotaError)) throw error;
          console.log(`openverse quota reached after ${openverse?.calls ?? 0} searches: rerun with --resume later`);
          break;
        }
        report.push(result);
        console.log(`[${processed}/${Math.min(targets.length, args.limit)}] ${key} -> ${result.outcome}${result.confidence ? ` (${result.confidence})` : ""} ${((Date.now() - started) / 1000).toFixed(1)}s${result.reasons.length && result.outcome !== "published" ? ` · ${result.reasons.slice(-2).join("; ")}` : ""}`);
        if (!args.dryRun) {
          done.add(key);
          await writeFile(statePath, JSON.stringify([...done]));
        }
        if (processed % 10 === 0) await updateJob(args.jobId, { summary: { processed } });
      }
    } finally {
      worker.close();
    }

    const counts = await writeReport(reportBase, report, { mode: "commons", selected: targets.length, total, collisions });
    if (!args.dryRun && !args.resume && processed > 0 && processed >= targets.length) await writeFile(statePath, "[]");
    console.log(JSON.stringify({ counts, report: `${reportBase}.json` }));
    await updateJob(args.jobId, { status: "done", summary: counts });
  } catch (error) {
    await updateJob(args.jobId, { status: "failed", error: (error as Error).message });
    throw error;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
