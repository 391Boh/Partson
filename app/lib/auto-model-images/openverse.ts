// Openverse (api.openverse.org) as a second photo source, for models Commons
// has nothing for: mostly Flickr photos under CC0, public domain, CC BY or
// CC BY-SA, the licences that allow commercial use and modification. Flickr
// titles are free text, so a photo is tied to a generation by the model year
// in its title or tags falling inside the 1C years. Nothing from here is
// published without a person's review (confidence is never "high").
// Only api.openverse.org (search) and live.staticflickr.com (files) are fetched.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ParsedAutoModelName } from "app/lib/auto-model-images/model-name";
import { commonsBrandNames, commonsFamilyName, type CommonsCandidate } from "app/lib/auto-model-images/wikimedia";

const API = "https://api.openverse.org/v1/images/";
const FILE_HOSTS = new Set(["live.staticflickr.com", "farm1.staticflickr.com", "farm2.staticflickr.com", "farm3.staticflickr.com", "farm4.staticflickr.com", "farm5.staticflickr.com", "farm6.staticflickr.com", "farm7.staticflickr.com", "farm8.staticflickr.com", "farm9.staticflickr.com"]);
const USER_AGENT = "PartsON-catalog-model-images/1.0 (https://partson.shop; catalog car photos)";
const LICENSES = new Set(["by", "by-sa", "cc0", "pdm"]);

export class OpenverseQuotaError extends Error {
  name = "OpenverseQuotaError";
}

export interface OpenverseClientOptions {
  cacheDir?: string;
  /** Registered app (client_credentials): a far larger quota than anonymous use. */
  clientId?: string;
  clientSecret?: string;
  delayMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface OpenverseResult {
  id: string;
  title: string;
  url: string;
  foreign_landing_url: string;
  creator?: string | null;
  license: string;
  license_version?: string | null;
  license_url?: string | null;
  width?: number | null;
  height?: number | null;
  tags?: { name: string }[] | null;
  source?: string;
}

export class OpenverseClient {
  private lastCall = 0;
  private token: { value: string; expires: number } | null = null;
  private readonly options: OpenverseClientOptions;
  /** Searches answered from the network (not the cache) this run. */
  calls = 0;
  constructor(options: OpenverseClientOptions = {}) {
    this.options = options;
  }

  /** Bearer token for a registered app; null for anonymous use. */
  private async bearer(): Promise<string | null> {
    const { clientId, clientSecret } = this.options;
    if (!clientId || !clientSecret) return null;
    if (this.token && this.token.expires > Date.now() + 60_000) return this.token.value;
    const response = await (this.options.fetchImpl ?? fetch)(`${API.replace(/images\/$/, "")}auth_tokens/token/`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": USER_AGENT },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`openverse token ${response.status} (is the app's email verified?)`);
    const data = (await response.json()) as { access_token: string; expires_in: number };
    this.token = { value: data.access_token, expires: Date.now() + data.expires_in * 1000 };
    return this.token.value;
  }

  private async throttle() {
    const wait = this.lastCall + (this.options.delayMs ?? 1500) - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    this.lastCall = Date.now();
  }

  async search(q: string, page = 1): Promise<OpenverseResult[]> {
    const params = new URLSearchParams({ q, license: [...LICENSES].join(","), source: "flickr", page_size: "20", page: String(page), aspect_ratio: "wide", mature: "false" });
    const url = `${API}?${params}`;
    const cacheFile = this.options.cacheDir ? join(this.options.cacheDir, `${createHash("sha1").update(url).digest("hex")}.json`) : null;
    if (cacheFile) {
      const cached = await readFile(cacheFile, "utf8").catch(() => "");
      if (cached) return JSON.parse(cached);
    }
    for (let attempt = 0; ; attempt++) {
      await this.throttle();
      const token = await this.bearer();
      const response = await (this.options.fetchImpl ?? fetch)(url, {
        headers: { "user-agent": USER_AGENT, ...(token ? { authorization: `Bearer ${token}` } : {}) },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 30_000),
      }).catch((error: Error) => error);
      if (response instanceof Error || response.status >= 500) {
        if (attempt >= 2) throw response instanceof Error ? response : new Error(`openverse ${response.status}`);
        await new Promise((resolve) => setTimeout(resolve, 3000 * (attempt + 1)));
        continue;
      }
      // The anonymous daily quota is spent: stop the run, resume tomorrow.
      if (response.status === 429) throw new OpenverseQuotaError("openverse quota reached");
      if (response.status === 401 && this.token && attempt < 2) {
        this.token = null;
        continue;
      }
      this.calls++;
      const data = (await response.json()) as { results?: OpenverseResult[] };
      if (!response.ok) return [];
      const results = data.results ?? [];
      if (cacheFile) {
        await mkdir(this.options.cacheDir!, { recursive: true });
        await writeFile(cacheFile, JSON.stringify(results));
      }
      return results;
    }
  }

  async download(url: string, maxBytes = 15 * 1024 * 1024): Promise<Buffer> {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !FILE_HOSTS.has(parsed.hostname)) throw new Error(`refusing to fetch ${parsed.hostname}`);
    await this.throttle();
    const response = await (this.options.fetchImpl ?? fetch)(url, {
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 60_000),
    });
    if (!response.ok) throw new Error(`download ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error("file too large");
    return buffer;
  }
}

// Words in a Flickr title that rule a photo out (SEAT/seat handled below).
const BAD_TITLE = /\b(?:interior|interieur|cockpit|dashboard|engine|motor|trunk|boot|seats?|wheels?|rims?|badge|emblem|logo|grill?e|headlights?|tail ?lights?|lamps?|detail|rear|back|heck|police|polizei|politie|policia|taxi|ambulance|fire|military|crash(?:ed)?|accident|damaged|wreck(?:ed)?|junk(?:yard)?|scrap|burn(?:ed|t)|rally|racing|race|racecar|drift|motorsport|tuning|tuned|modified|stance[d]?|slammed|lowered|concept|prototype|model car|diecast|die-cast|scale|toy|lego|hot ?wheels|matchbox|advert|brochure|ad\b|poster|render|drawing|sketch|limo|hearse|camper|wedding|mirror|key|steering|door|roof|hood|bonnet|underside|chassis|cutaway|sticker|decal|wrap(?:ped)?|livery|parts?|for sale|dealer|advert\w*|magazine|catalog(?:ue)?|patrol|sheriff|highway|trooper|fleet|vs\.?|versus|and|with|meets)\b/i;
// Tags are noisier: only the strongest signals.
const BAD_TAG = /^(?:interior|engine|dashboard|police|taxi|crash|accident|wreck|rally|racing|race|drift|toy|diecast|lego|hotwheels|matchbox|model ?car|scale ?model|junkyard|rear|tuning|stance)$/i;

const WORD = (value: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^\\p{L}\\p{N}])`, "iu");
const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");
const ROMAN: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };

export interface OpenverseQuery {
  brand: string;
  model: string;
  parsed: ParsedAutoModelName;
  yearFrom: number | null;
  yearTo: number | null;
}

const yearsIn = (text: string) => [...text.matchAll(/(?:^|[^0-9])((?:19[5-9]|20[0-3])\d)(?=$|[^0-9])/g)].map((match) => Number(match[1]));

/** Scores one Openverse result against a model; null when it does not fit. */
export function scoreOpenverseResult(query: OpenverseQuery, result: OpenverseResult): CommonsCandidate | null {
  if (!LICENSES.has(result.license)) return null;
  const width = result.width ?? 0;
  const height = result.height ?? 0;
  if (width < 900 || !height || width / height < 1.2) return null;
  const brands = commonsBrandNames(query.brand);
  const family = commonsFamilyName(query.brand, query.parsed.base);
  const title = (result.title ?? "").replace(/_/g, " ");
  const tags = (result.tags ?? []).map((tag) => tag.name);
  const withoutBrand = brands.reduce((rest, name) => rest.replace(WORD(name), " "), title);
  if (BAD_TITLE.test(withoutBrand)) return null;
  if (tags.some((tag) => BAD_TAG.test(tag))) return null;

  const brandHit = brands.some((name) => WORD(name).test(title) || tags.some((tag) => squash(tag) === squash(name)));
  // The family must be in the title itself: tags alone tie too many unrelated photos.
  const familyHit = WORD(family).test(title);
  if (!brandHit || !familyHit) return null;
  // Two cars named in one title ("Renault Mégane / Ford Escort") are two cars in one frame.
  if (/\s[/&+]\s|,\s*\d{4}\s/.test(title)) return null;
  // "Kia Rio" must not take a "Kia Rio X-Line": a longer family name in the title.
  const after = new RegExp(`${family.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+([A-Za-z][\\w-]*)`, "i").exec(title)?.[1];
  if (after && /^(?:x-?line|cross|gt|rs|sport|wagon|estate|van|pickup|coupe|cabrio(?:let)?|convertible|limo|electric|ev|hybrid|plus|max|l|xl)$/i.test(after) && !new RegExp(`\\b${after}\\b`, "i").test(query.parsed.base)) return null;

  if (query.yearFrom == null) return null;
  const yearTo = query.yearTo ?? query.yearFrom + 6;
  const titleYears = yearsIn(title);
  const tagYears = tags.flatMap(yearsIn);
  const years = titleYears.length ? titleYears : tagYears;
  if (!years.length) return null;
  const year = years[0];
  if (year < query.yearFrom || year > yearTo) return null;

  const reasons = [`openverse ${result.source ?? "flickr"}: "${title.slice(0, 80)}"`, `year ${year} in ${query.yearFrom}-${yearTo}`];
  let score = 5;
  if (titleYears.length) score += 2;
  const roman = query.parsed.generationRoman;
  if (query.parsed.chassis.some((code) => WORD(code).test(title) || tags.some((tag) => squash(tag).endsWith(squash(code))))) {
    score += 3;
    reasons.push("chassis code named");
  } else if (roman && (new RegExp(`\\bMk\\.?\\s?${ROMAN[roman] ?? 0}\\b`, "i").test(title) || WORD(`${family} ${roman}`).test(title))) {
    score += 2;
    reasons.push("generation named");
  }
  if (year > query.yearFrom && year < yearTo) score += 1; // clear of a facelift boundary
  if (width >= 1600) score += 1;

  const license = result.license === "cc0" ? "CC0" : result.license === "pdm" ? "Public domain" : `CC ${result.license.toUpperCase()}${result.license_version ? ` ${result.license_version}` : ""}`;
  return {
    title: `openverse:${result.id}`,
    pageUrl: result.foreign_landing_url,
    url: result.url,
    width,
    height,
    license,
    licenseUrl: result.license_url ?? undefined,
    author: (result.creator ?? "").trim() || "Flickr user",
    categories: tags.slice(0, 12),
    score,
    reasons,
    confidence: "medium",
  };
}

/**
 * Candidates for one model: one family-wide search (shared through the cache
 * by every generation of the family) and one for the model's middle year.
 */
export async function findOpenverseCandidates(client: OpenverseClient, query: OpenverseQuery, limit = 6): Promise<CommonsCandidate[]> {
  if (query.yearFrom == null) return [];
  const brand = commonsBrandNames(query.brand)[0];
  const family = commonsFamilyName(query.brand, query.parsed.base);
  const yearTo = query.yearTo ?? query.yearFrom + 6;
  const middle = Math.round((query.yearFrom + yearTo) / 2);
  // The middle year, then the family at large, then the generation's first and last years.
  const queries = [...new Set([`${brand} ${family} ${middle}`, `${brand} ${family}`, `${brand} ${family} ${query.yearFrom}`, `${brand} ${family} ${yearTo}`])];
  const pools: OpenverseResult[][] = [];
  for (const q of queries) pools.push(await client.search(q));
  const seen = new Set<string>();
  const scored: CommonsCandidate[] = [];
  for (const result of pools.flat()) {
    if (seen.has(result.id)) continue;
    seen.add(result.id);
    const candidate = scoreOpenverseResult(query, result);
    if (candidate) scored.push(candidate);
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}
