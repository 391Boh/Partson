import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";

import { verifyAdminRequest } from "app/api/_lib/admin-auth";
import { checkRateLimit, setRateLimitHeaders } from "app/api/_lib/rateLimit";
import { readJsonObject } from "app/api/_lib/requestValidation";
import { carBrands } from "app/components/carBrands";
import { getModelsForBrand, getVerifiedAutoModelKeys } from "app/lib/auto-directory-data";
import { buildAutoModelKey, splitAutoModelKey } from "app/lib/auto-model-keys";
import { AutoModelImageInputError, inspectInput, MAX_INPUT_BYTES, segmenterAvailable } from "app/lib/auto-model-images/process";
import {
  getAutoModelImagesDir,
  JOB_ID_PATTERN,
  readJob,
  readManifest,
  rollbackRecord,
  saveOriginal,
  updateManifest,
  writeJob,
  type AutoModelImageJob,
  type AutoModelImageRecord,
} from "app/lib/auto-model-images/store";
import { buildAutoBrandPath, buildAutoModelPath } from "app/lib/catalog-links";

export const runtime = "nodejs";

// Admin control of car-model photos. Heavy work (download, segmentation,
// resizing) never runs in this process: uploads and imports become jobs —
// a separate `scripts/import-auto-model-images.ts` process — and the
// response carries the job id to poll with GET ?job=<id>. The server never
// fetches a URL given by the caller: imports only search Wikimedia Commons.
//
//   GET    ?key=BRAND::Model | ?job=<id> | (summary)
//   POST   multipart: key + file          -> job (own photo, kept as manual)
//          JSON {action:"import", brand?, model?, missing?, limit?} -> job
//   PATCH  JSON {key, action:"approve"|"reject"|"rollback", versionId?}
//   DELETE ?key=BRAND::Model              -> unpublished, files kept for rollback

const json = (payload: unknown, status = 200, extra?: Headers) => {
  const headers = new Headers(extra);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new NextResponse(JSON.stringify(payload), { status, headers });
};

const limited = (request: NextRequest, bucket: string, limit: number) => {
  const result = checkRateLimit({ req: request, key: `auto-model-images-${bucket}`, limit, windowMs: 60_000 });
  if (result.ok) return null;
  const headers = new Headers();
  setRateLimitHeaders(headers, result);
  return json({ ok: false, error: "Too many requests" }, 429, headers);
};

/** A model key the catalog really has: a known make and a 1C model name. */
async function resolveModelKey(raw: unknown): Promise<{ brand: string; model: string; key: string } | null> {
  if (typeof raw !== "string" || raw.length > 160) return null;
  const pair = splitAutoModelKey(raw.trim());
  if (!pair || !carBrands.some((brand) => brand.name === pair.brand)) return null;
  const key = buildAutoModelKey(pair.brand, pair.model);
  const verified = await getVerifiedAutoModelKeys();
  if (verified?.has(key)) return { ...pair, key };
  const models = await getModelsForBrand(pair.brand).catch(() => null);
  return models?.models.some((model) => model.name === pair.model) ? { ...pair, key } : null;
}

const revalidateModel = (brand: string, model: string) => {
  revalidatePath(buildAutoBrandPath(brand));
  revalidatePath(buildAutoModelPath(brand, model));
};

const publicRecord = (record: AutoModelImageRecord) => ({
  key: record.key,
  status: record.status,
  manual: record.manual,
  updatedAt: record.updatedAt,
  current: record.current
    ? {
        id: record.current.id,
        source: record.current.source,
        confidence: record.current.confidence,
        reasons: record.current.reasons,
        variants: record.current.variants,
        segmentation: record.current.segmentation,
        qa: record.current.qa,
      }
    : null,
  history: record.history.map((version) => ({ id: version.id, createdAt: version.createdAt, source: version.source.title })),
});

async function runningJob(dir: string): Promise<AutoModelImageJob | null> {
  const files = await readdir(join(dir, "jobs")).catch(() => [] as string[]);
  for (const file of files.slice(-50)) {
    const job = await readJob(file.replace(/\.json$/, ""), dir);
    if (!job || (job.status !== "running" && job.status !== "queued")) continue;
    const alive = job.pid ? (() => { try { process.kill(job.pid!, 0); return true; } catch { return false; } })() : Date.now() - Date.parse(job.createdAt) < 60_000;
    if (alive) return job;
  }
  return null;
}

async function startJob(args: string[], startedBy: string): Promise<AutoModelImageJob> {
  const dir = getAutoModelImagesDir();
  const id = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  const job: AutoModelImageJob = { id, status: "queued", args, startedBy, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  await writeJob(job, dir);
  const cwd = process.cwd();
  const child = spawn(
    process.execPath,
    [join(/* turbopackIgnore: true */ cwd, "node_modules", "tsx", "dist", "cli.mjs"), "--require", "./scripts/preload.cjs", "scripts/import-auto-model-images.ts", ...args, `--job=${id}`],
    { cwd, detached: true, stdio: "ignore", env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=768" } }
  );
  child.unref();
  return { ...job, pid: child.pid };
}

export async function GET(request: NextRequest) {
  const tooMany = limited(request, "read", 60);
  if (tooMany) return tooMany;
  const admin = await verifyAdminRequest(request);
  if (!admin) return json({ ok: false, error: "Unauthorized" }, 401);

  const jobId = request.nextUrl.searchParams.get("job");
  if (jobId) {
    if (!JOB_ID_PATTERN.test(jobId)) return json({ ok: false, error: "bad job id" }, 400);
    const job = await readJob(jobId);
    return job ? json({ ok: true, job }) : json({ ok: false, error: "job not found" }, 404);
  }

  const manifest = await readManifest();
  const key = request.nextUrl.searchParams.get("key");
  if (key) {
    const record = manifest.records[key];
    return record ? json({ ok: true, record: publicRecord(record) }) : json({ ok: false, error: "no photo for this model" }, 404);
  }

  const byStatus: Record<string, number> = {};
  const byBrand: Record<string, Record<string, number>> = {};
  for (const record of Object.values(manifest.records)) {
    byStatus[record.status] = (byStatus[record.status] ?? 0) + 1;
    byBrand[record.brand] ??= {};
    byBrand[record.brand][record.status] = (byBrand[record.brand][record.status] ?? 0) + 1;
  }
  const review = Object.values(manifest.records)
    .filter((record) => record.status === "review")
    .slice(0, 200)
    .map((record) => ({ key: record.key, reasons: record.current?.reasons ?? [], source: record.current?.source.pageUrl }));
  return json({ ok: true, updatedAt: manifest.updatedAt, byStatus, byBrand, review, running: await runningJob(getAutoModelImagesDir()) });
}

export async function POST(request: NextRequest) {
  const tooMany = limited(request, "write", 10);
  if (tooMany) return tooMany;
  const admin = await verifyAdminRequest(request);
  if (!admin) return json({ ok: false, error: "Unauthorized" }, 401);
  const dir = getAutoModelImagesDir();

  const contentType = request.headers.get("content-type") || "";
  if (contentType.startsWith("multipart/form-data")) {
    const declared = Number(request.headers.get("content-length") || 0);
    if (declared > MAX_INPUT_BYTES + 64 * 1024) return json({ ok: false, error: "file too large" }, 413);
    const form = await request.formData().catch(() => null);
    if (!form) return json({ ok: false, error: "invalid form data" }, 400);
    const target = await resolveModelKey(form.get("key"));
    if (!target) return json({ ok: false, error: "unknown model key (BRAND::exact 1C model name)" }, 400);
    const file = form.get("file");
    if (!(file instanceof File)) return json({ ok: false, error: "file is required" }, 400);
    if (file.size > MAX_INPUT_BYTES) return json({ ok: false, error: "file too large" }, 413);
    const buffer = Buffer.from(await file.arrayBuffer());
    let inspected;
    try {
      inspected = await inspectInput(buffer); // real format, bytes and pixels
    } catch (error) {
      if (error instanceof AutoModelImageInputError) return json({ ok: false, error: error.message }, 400);
      throw error;
    }
    const { file: original } = await saveOriginal(buffer, inspected.format, dir);
    const author = String(form.get("author") ?? "").slice(0, 160);
    const license = String(form.get("license") ?? "").slice(0, 120);
    const job = await startJob(
      [`--original=${original}`, `--brand=${target.brand}`, `--model=${target.model}`, ...(author ? [`--author=${author}`] : []), ...(license ? [`--license=${license}`] : []), `--actor=${admin.email || admin.uid}`],
      admin.email || admin.uid
    );
    return json({ ok: true, job: { id: job.id, status: job.status }, key: target.key }, 202);
  }

  const body = await readJsonObject(request, { maxBytes: 4096 });
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  if (body.value.action !== "import") return json({ ok: false, error: "action must be import" }, 400);
  const args: string[] = [];
  if (body.value.model != null) {
    const target = await resolveModelKey(`${body.value.brand}::${body.value.model}`);
    if (!target) return json({ ok: false, error: "unknown model" }, 400);
    args.push(`--brand=${target.brand}`, `--model=${target.model}`);
  } else if (body.value.brand != null) {
    if (typeof body.value.brand !== "string" || !carBrands.some((brand) => brand.name === body.value.brand)) return json({ ok: false, error: "unknown brand" }, 400);
    args.push(`--brand=${body.value.brand}`);
  }
  if (body.value.missing === true) args.push("--missing");
  if (body.value.force === true) args.push("--force");
  const limit = Number(body.value.limit);
  if (Number.isInteger(limit) && limit > 0) args.push(`--limit=${Math.min(limit, 2000)}`);
  if (await runningJob(dir)) return json({ ok: false, error: "another import is running" }, 409);
  // Commons photos need background removal; without rembg here (production
  // keeps it off the server) a batch would only download files to fail them.
  if (!(await segmenterAvailable())) {
    return json({ ok: false, error: "background removal is not installed on this server: run the import locally and sync the folder" }, 503);
  }
  const job = await startJob(args, admin.email || admin.uid);
  return json({ ok: true, job: { id: job.id, status: job.status } }, 202);
}

export async function PATCH(request: NextRequest) {
  const tooMany = limited(request, "write", 30);
  if (tooMany) return tooMany;
  const admin = await verifyAdminRequest(request);
  if (!admin) return json({ ok: false, error: "Unauthorized" }, 401);
  const body = await readJsonObject(request, { maxBytes: 2048 });
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  const { key, action, versionId } = body.value;
  if (typeof key !== "string" || !["approve", "reject", "rollback"].includes(String(action))) {
    return json({ ok: false, error: "key and action (approve | reject | rollback) are required" }, 400);
  }
  if (versionId != null && (typeof versionId !== "string" || !/^[a-f0-9]{10}$/.test(versionId))) return json({ ok: false, error: "bad versionId" }, 400);

  const result = await updateManifest((manifest) => {
    const record = manifest.records[key];
    if (!record) return { status: 404, error: "no photo for this model" } as const;
    if (action === "approve") {
      if (!record.current) return { status: 409, error: "nothing to approve" } as const;
      record.status = "published";
      record.manual = true; // a person checked it: imports keep their hands off
    } else if (action === "reject") {
      record.status = "rejected";
      // Remember the file so a later import picks another one.
      if (record.current?.source.kind === "wikimedia" || record.current?.source.kind === "openverse") {
        record.rejectedSources = [...new Set([...(record.rejectedSources ?? []), record.current.source.title])];
      }
    } else if (!rollbackRecord(record, versionId as string | undefined)) {
      return { status: 409, error: "no earlier version" } as const;
    }
    record.updatedAt = new Date().toISOString();
    record.note = `${action} by ${admin.email || admin.uid}`;
    return { status: 200, record: publicRecord(record), brand: record.brand, model: record.model } as const;
  });
  if ("error" in result) return json({ ok: false, error: result.error }, result.status);
  revalidateModel(result.brand, result.model);
  return json({ ok: true, record: result.record });
}

export async function DELETE(request: NextRequest) {
  const tooMany = limited(request, "write", 30);
  if (tooMany) return tooMany;
  const admin = await verifyAdminRequest(request);
  if (!admin) return json({ ok: false, error: "Unauthorized" }, 401);
  const key = request.nextUrl.searchParams.get("key") || "";
  const result = await updateManifest((manifest) => {
    const record = manifest.records[key];
    if (!record) return null;
    record.status = "unpublished"; // files and history stay: PATCH approve or rollback brings it back
    record.manual = true;
    record.updatedAt = new Date().toISOString();
    record.note = `unpublished by ${admin.email || admin.uid}`;
    return { brand: record.brand, model: record.model };
  });
  if (!result) return json({ ok: false, error: "no photo for this model" }, 404);
  revalidateModel(result.brand, result.model);
  return json({ ok: true, key, status: "unpublished" });
}
