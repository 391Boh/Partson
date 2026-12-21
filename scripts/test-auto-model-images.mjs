// Car-model photos: label parsing, licence filter, processing, the store's
// protection/rollback rules, the page reader and the admin API's guards.
// Offline: no Commons, no rembg (cut-outs with real alpha keep it), no 1C.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import "./preload.cjs";

const load = createRequire(import.meta.url);
const dir = await mkdtemp(join(tmpdir(), "partson-auto-model-images-"));
process.env.AUTO_MODEL_IMAGES_DIR = dir;
process.env.AUTO_MODEL_SITEMAP_SNAPSHOT_PATH = join(dir, "missing-snapshot.json");

const { parseAutoModelName } = load("../app/lib/auto-model-images/model-name.ts");
const { isCommercialFreeLicense, findCommonsCandidates } = load("../app/lib/auto-model-images/wikimedia.ts");
const { processAutoModelImage, judgeMask, inspectInput, AutoModelImageInputError } = load("../app/lib/auto-model-images/process.ts");
const store = load("../app/lib/auto-model-images/store.ts");
const { importOwnFile } = load("../app/lib/auto-model-images/pipeline.ts");
const { scoreOpenverseResult } = load("../app/lib/auto-model-images/openverse.ts");

try {
  // ── 1C labels ──
  const golf6 = parseAutoModelName("Golf VI");
  const golf7 = parseAutoModelName("Golf VII");
  const golf7fl = parseAutoModelName("Golf VII Рестайлинг");
  assert.equal(golf6.generation, 6);
  assert.equal(golf7.generation, 7, "Golf VI and Golf VII are different generations");
  assert.equal(golf7fl.facelift, 1);
  assert.equal(golf7.facelift, 0);
  const e9x = parseAutoModelName("3er V E9x Рестайлинг");
  assert.deepEqual([e9x.base, e9x.generationRoman, e9x.chassis.join("/"), e9x.facelift], ["3er", "V", "E9x", 1]);
  const cut = parseAutoModelName("S-klasse VI W222, C217 Ре");
  assert.deepEqual([cut.base, cut.chassis.join("/"), cut.facelift], ["S-klasse", "W222/C217", 1], "a facelift word cut to two letters by 1C still counts");
  assert.equal(parseAutoModelName("A3 II 8P Рестайлинг 2").facelift, 2);
  assert.equal(parseAutoModelName("Golf R32 IV").base, "Golf R32");
  assert.deepEqual(parseAutoModelName("W124").chassis, ["W124"]);

  // ── licences: commercial use + modification only ──
  for (const ok of ["CC0", "CC BY 4.0", "CC BY-SA 3.0", "CC BY-SA 3.0 de", "Public domain", "Attribution"]) assert.ok(isCommercialFreeLicense(ok), ok);
  for (const bad of ["CC BY-NC 2.0", "CC BY-ND 4.0", "CC BY-NC-SA 3.0", "GFDL", "Fair use", "", undefined]) assert.ok(!isCommercialFreeLicense(bad), String(bad));

  // ── processing: a synthetic cut-out (alpha kept, no rembg needed) ──
  const carSvg = (w, h, x, y, cw, ch) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="40" fill="#d0d4d8"/><rect x="${x + cw * 0.15}" y="${y - ch * 0.35}" width="${cw * 0.55}" height="${ch * 0.4}" rx="30" fill="#ffffff"/></svg>`);
  const cutout = await sharp(carSvg(1600, 1000, 200, 450, 1100, 330)).png().toBuffer();
  const inspected = await inspectInput(cutout);
  assert.equal(inspected.hasUsableAlpha, true, "a real cut-out keeps its alpha");
  const processed = await processAutoModelImage(cutout);
  assert.equal(processed.segmentation, "alpha-kept");
  for (const [width, height] of [[480, 270], [800, 450], [1200, 675]]) {
    const meta = await sharp(processed.variants[String(width)].buffer).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height, meta.hasAlpha], ["webp", width, height, true]);
  }
  // White body panel survives (no colour keying) and the wheels sit on the line.
  const { data, info } = await sharp(processed.variants["1200"].buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alphaAt = (x, y) => data[(y * info.width + x) * 4 + 3];
  let lowest = 0;
  for (let y = 0; y < info.height; y++) if (alphaAt(600, y) > 128) lowest = y;
  assert.ok(Math.abs(lowest - Math.round(675 * 0.94)) <= 2, `wheel line at 94% height, got ${lowest}`);
  let whiteKept = false;
  for (let y = 0; y < info.height && !whiteKept; y++) {
    const i = (y * info.width + 500) * 4;
    if (data[i + 3] > 200 && data[i] > 245 && data[i + 1] > 245 && data[i + 2] > 245) whiteKept = true;
  }
  assert.ok(whiteKept, "white parts of the car stay opaque");
  assert.ok(judgeMask(processed.qa).ok, judgeMask(processed.qa).reasons.join("; "));

  const croppedCar = await sharp(carSvg(1600, 1000, -50, 500, 1300, 500)).png().toBuffer();
  const croppedQa = (await processAutoModelImage(croppedCar)).qa;
  assert.equal(croppedQa.cropped, true, "a car cut by the photo edge is caught");
  assert.ok(!judgeMask(croppedQa).ok);
  const headOn = await sharp(carSvg(1600, 1200, 500, 500, 600, 520)).png().toBuffer();
  assert.ok(!judgeMask((await processAutoModelImage(headOn)).qa).ok, "a near-square (head-on) silhouette is not a 3/4 view");

  await assert.rejects(() => inspectInput(Buffer.from("not an image")), AutoModelImageInputError, "an invalid file is refused");
  await assert.rejects(() => inspectInput(Buffer.from("GIF89a")), AutoModelImageInputError);
  const tiny = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#fff" } }).jpeg().toBuffer();
  await assert.rejects(() => inspectInput(tiny), /narrower/, "too small to look good in the header");
  const gif = await sharp({ create: { width: 1000, height: 600, channels: 3, background: "#fff" } }).gif().toBuffer();
  await assert.rejects(() => inspectInput(gif), /only JPEG, PNG or WebP/, "the real format decides, not the name");

  // ── store + pipeline: publish, protection, rollback ──
  const target = { brand: "VOLKSWAGEN", model: "Golf VII", yearFrom: 2012, yearTo: 2017 };
  const first = await importOwnFile(target, cutout, { kind: "import", title: "golf.png", author: "Test", license: "CC0" }, { actor: "test" });
  assert.equal(first.outcome, "published");
  let manifest = await store.readManifest(dir);
  const record = manifest.records["VOLKSWAGEN::Golf VII"];
  assert.equal(record.status, "published");
  assert.equal(record.manual, true, "an owner's file is protected from imports");
  for (const variant of Object.values(record.current.variants)) {
    assert.match(variant.file, /^volkswagen-golf-vii-[a-f0-9]{10}-(480|800|1200)\.webp$/);
    assert.ok((await readFile(join(dir, "public", variant.file))).length > 0);
  }
  assert.ok((await readFile(join(dir, "originals", record.current.original.file))).length === cutout.length, "the original is kept for re-processing");

  // An automatic import must not replace a manual photo…
  const fakeVersion = { ...record.current, id: "0000000000", checksum: "f".repeat(64) };
  manifest = await store.readManifest(dir);
  assert.deepEqual(store.applyVersion(manifest, { key: record.key, brand: target.brand, model: target.model, version: fakeVersion, status: "published", manual: false }), { applied: false, reason: "manual-protected" });
  // …a forced one may, and the old version stays for rollback.
  assert.equal(store.applyVersion(manifest, { key: record.key, brand: target.brand, model: target.model, version: fakeVersion, status: "published", manual: false, force: true }).applied, true);
  assert.equal(manifest.records[record.key].history[0].id, record.current.id);
  assert.ok(store.rollbackRecord(manifest.records[record.key]));
  assert.equal(manifest.records[record.key].current.id, record.current.id, "rollback restores the previous photo");

  // A second, different generation keeps its own photo.
  await importOwnFile({ ...target, model: "Golf VI" }, await sharp(carSvg(1600, 1000, 180, 470, 1150, 300)).png().toBuffer(), { kind: "import", title: "golf6.png" }, { actor: "test" });
  manifest = await store.readManifest(dir);
  assert.notEqual(manifest.records["VOLKSWAGEN::Golf VI"].current.checksum, manifest.records["VOLKSWAGEN::Golf VII"].current.checksum);

  // ── page reader: one read per make, only published records ──
  const { getAutoModelPhotosForBrand, getAutoModelPhoto } = load("../app/lib/auto-model-images/read.ts");
  let photos = await getAutoModelPhotosForBrand("VOLKSWAGEN", ["Golf VI", "Golf VII", "Polo V"]);
  assert.deepEqual(Object.keys(photos).sort(), ["Golf VI", "Golf VII"]);
  assert.match(photos["Golf VII"].src, /^\/auto-model-images\/volkswagen-golf-vii-[a-f0-9]{10}-480\.webp$/);
  assert.equal((await getAutoModelPhoto("VOLKSWAGEN", "Golf VII")).credit.license, "CC0");
  await store.updateManifest((m) => { m.records["VOLKSWAGEN::Golf VI"].status = "review"; }, dir);
  photos = await getAutoModelPhotosForBrand("VOLKSWAGEN", ["Golf VI", "Golf VII"]);
  assert.deepEqual(Object.keys(photos), ["Golf VII"], "photos waiting for review never reach the site");
  await new Promise((resolve) => setTimeout(resolve, 20));
  await writeFile(join(dir, "manifest.json"), "{broken");
  photos = await getAutoModelPhotosForBrand("VOLKSWAGEN", ["Golf VII"]);
  assert.deepEqual(Object.keys(photos), ["Golf VII"], "a broken manifest keeps the last good photos");
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));

  // ── image route ──
  const { GET: getImage } = load("../app/auto-model-images/[file]/route.ts");
  const file = manifest.records["VOLKSWAGEN::Golf VII"].current.variants["480"].file;
  let response = await getImage(new Request(`http://x/auto-model-images/${file}`), { params: Promise.resolve({ file }) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /immutable/);
  response = await getImage(new Request("http://x/auto-model-images/x"), { params: Promise.resolve({ file: "../manifest.json" }) });
  assert.equal(response.status, 404, "no path traversal out of the public folder");

  // ── admin API guards ──
  let admin = null;
  const stub = (path, exports) => { load.cache[load.resolve(path)] = { loaded: true, exports }; };
  stub("../app/api/_lib/admin-auth.ts", { verifyAdminRequest: async () => admin });
  stub("../app/lib/auto-directory-data.ts", {
    getVerifiedAutoModelKeys: async () => new Set(["VOLKSWAGEN::Golf VII", "VOLKSWAGEN::Golf VI"]),
    getModelsForBrand: async () => null,
  });
  load("next/cache").revalidatePath = () => {};
  const { NextRequest } = load("next/server");
  const api = load("../app/api/admin/auto-model-images/route.ts");
  const url = "https://partson.test/api/admin/auto-model-images";
  const form = (key, buffer, type = "image/png") => {
    const body = new FormData();
    body.set("key", key);
    body.set("file", new Blob([buffer], { type }), "car.png");
    return new NextRequest(url, { method: "POST", body, headers: { "x-forwarded-for": "10.0.0.1" } });
  };

  assert.equal((await api.GET(new NextRequest(url))).status, 401, "no token, no access");
  assert.equal((await api.POST(form("VOLKSWAGEN::Golf VII", cutout))).status, 401);
  assert.equal((await api.DELETE(new NextRequest(`${url}?key=VOLKSWAGEN::Golf%20VII`, { method: "DELETE" }))).status, 401);
  admin = { uid: "u1", email: "admin@test" };
  let payload = await (await api.GET(new NextRequest(url))).json();
  assert.equal(payload.byStatus.published, 2);
  assert.equal((await api.POST(form("VOLKSWAGEN::Golf IX", cutout))).status, 400, "unknown model key");
  assert.equal((await api.POST(form("NOT A BRAND::Golf VII", cutout))).status, 400);
  response = await api.POST(form("VOLKSWAGEN::Golf VII", Buffer.from("<?php echo 1;")));
  assert.equal(response.status, 400, "a non-image upload is refused before any processing");
  response = await api.POST(new NextRequest(url, { method: "POST", body: JSON.stringify({ action: "import", brand: "NOPE", url: "https://evil.test/x.jpg" }), headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.2" } }));
  assert.equal(response.status, 400, "unknown make is refused; a caller-given URL is never read");
  response = await api.POST(new NextRequest(url, { method: "POST", body: JSON.stringify({ action: "fetch-url", url: "https://evil.test/x.jpg" }), headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.2" } }));
  assert.equal(response.status, 400, "there is no fetch-by-URL action");
  // DELETE unpublishes, PATCH approve brings it back.
  response = await api.DELETE(new NextRequest(`${url}?key=VOLKSWAGEN::Golf%20VII`, { method: "DELETE", headers: { "x-forwarded-for": "10.0.0.3" } }));
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(await getAutoModelPhotosForBrand("VOLKSWAGEN", ["Golf VII"])), []);
  response = await api.PATCH(new NextRequest(url, { method: "PATCH", body: JSON.stringify({ key: "VOLKSWAGEN::Golf VII", action: "approve" }), headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.3" } }));
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(await getAutoModelPhotosForBrand("VOLKSWAGEN", ["Golf VII"])), ["Golf VII"]);
  response = await api.PATCH(new NextRequest(url, { method: "PATCH", body: JSON.stringify({ key: "VOLKSWAGEN::Golf VII", action: "delete-all" }), headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.3" } }));
  assert.equal(response.status, 400);
  // ── Commons body-code categories ("Kia Rio (JB)") matched by model years ──
  {
    const files = {
      "Category:Kia Rio (DC)": ["File:2001 Kia Rio front.jpg", "File:2002 Kia Rio sedan front.jpg", "File:2003 Kia Rio front left.jpg", "File:2004 Kia Rio front.jpg"],
      "Category:Kia Rio (JB)": ["File:2006 Kia Rio front.jpg", "File:2007 Kia Rio LX front left.jpg", "File:2008 Kia Rio front.jpg", "File:2010 Kia Rio5 front.jpg", "File:2016 Kia Rio front.jpg"],
    };
    const calls = [];
    const client = {
      async api(params) {
        calls.push(params);
        if (params.list === "search") return { query: { search: [{ title: "Category:Kia Rio" }, { title: "Category:Kia Rio (DC)" }, { title: "Category:Kia Rio (JB)" }] } };
        if (params.list === "categorymembers") return { query: { categorymembers: params.cmtype === "subcat" ? [] : (files[params.cmtitle] ?? []).map((title) => ({ title })) } };
        const pages = params.titles.split("|").map((title) => ({ title, categories: [], imageinfo: [{ url: `https://upload.example/${title}`, thumburl: `https://upload.example/${title}`, width: 3000, height: 2000, extmetadata: { LicenseShortName: { value: "CC BY-SA 4.0" }, Artist: { value: "Someone" } } }] }));
        return { query: { pages } };
      },
    };
    const found = await findCommonsCandidates(client, { brand: "KIA", model: "Rio II", parsed: parseAutoModelName("Rio II"), yearFrom: 2005, yearTo: 2009 }, 6);
    assert.ok(found.length > 0, "the JB category is Rio II by its files' model years");
    assert.ok(found.every((candidate) => /200[5-9]|2010/.test(candidate.title)), "files of other years are left out");
    assert.equal(found[0].confidence, "high");
    const none = await findCommonsCandidates(client, { brand: "KIA", model: "Rio II", parsed: parseAutoModelName("Rio II"), yearFrom: null, yearTo: null }, 6);
    assert.ok(none.every((candidate) => candidate.confidence !== "high"), "without years no code category is tied to the generation");
  }
  // ── Openverse: licence, make/family, model year, bad context ──
  {
    const rio = { brand: "KIA", model: "Rio II", parsed: parseAutoModelName("Rio II"), yearFrom: 2005, yearTo: 2009 };
    const result = (title, extra = {}) => ({ id: title, title, url: "https://live.staticflickr.com/1/a_b.jpg", foreign_landing_url: "https://www.flickr.com/photos/x/1", creator: "A", license: "by-sa", license_version: "2.0", width: 1024, height: 683, tags: [], source: "flickr", ...extra });
    const ok = scoreOpenverseResult(rio, result("Kia Rio JB 1.4 EX 2007"));
    assert.ok(ok, "a 2007 Kia Rio is a Rio II");
    assert.equal(ok.confidence, "medium", "Openverse photos always go to review");
    assert.equal(ok.license, "CC BY-SA 2.0");
    assert.equal(scoreOpenverseResult(rio, result("2011 Kia Rio Ecodynamics")), null, "other years are left out");
    assert.equal(scoreOpenverseResult(rio, result("Kia Rio 2007", { license: "by-nc" })), null, "NC licences are never used");
    assert.equal(scoreOpenverseResult(rio, result("Crashed Kia Rio 2007")), null, "wrecks are left out");
    assert.equal(scoreOpenverseResult(rio, result("Kia Rio 2007 interior")), null, "interiors are left out");
    assert.equal(scoreOpenverseResult(rio, result("Kia Ceed 2007")), null, "another family is left out");
    assert.equal(scoreOpenverseResult(rio, result("Kia Rio 2007", { width: 640 })), null, "small files are left out");
    assert.equal(scoreOpenverseResult({ ...rio, yearFrom: null, yearTo: null }, result("Kia Rio 2007")), null, "no years, no tie to a generation");
    assert.equal(scoreOpenverseResult(rio, result("1997 Renault Megane / 2007 Kia Rio")), null, "two cars in one title are left out");
    assert.equal(scoreOpenverseResult(rio, result("2007 Kia Rio Highway Patrol")), null, "patrol cars are left out");
    assert.equal(scoreOpenverseResult(rio, result("2007 Hyundai Accent", { tags: [{ name: "kia" }, { name: "rio" }] })), null, "the family must be in the title");
    const seat = { brand: "SEAT", model: "Leon II", parsed: parseAutoModelName("Leon II"), yearFrom: 2005, yearTo: 2009 };
    assert.ok(scoreOpenverseResult(seat, result("SEAT Leon 2008")), "SEAT is the make, not a seat");
  }
  console.log("auto-model-images: ok");
} finally {
  await rm(dir, { recursive: true, force: true });
}
