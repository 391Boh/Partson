import "server-only";

import { getFirebaseAdminDb } from "app/lib/firebase-admin";

// Markup rules and price history live in Firestore, not in 1C: adding
// metadata objects (registers) to this BSP-based 1C base breaks the HTTP
// service's session parameters (ТекущийПользователь, access kinds), so 1C
// only gets code changes. Rules are passed to 1C on every repricing run.

export const PRICING_RULES_COLLECTION = "pricingRules";
export const PRICE_HISTORY_COLLECTION = "priceHistory";

export type PricingRule = {
  groupCode: string;
  groupName: string;
  producerId: string;
  producerName: string;
  purchaseFrom: number;
  markupPercent: number;
  minMarkup: number;
  comment: string;
};

export type PriceHistoryEntry = {
  code: string;
  article: string;
  price: number;
  purchase: number;
  promo: number;
  previousPrice: number;
  previousPurchase: number;
  previousPromo: number;
  source: string;
  user: string;
};

export type PriceHistoryRecord = PriceHistoryEntry & { date: string; at: number };

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const str = (value: unknown, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "");

export const pricingRuleKey = (rule: Pick<PricingRule, "groupCode" | "producerId" | "purchaseFrom">) =>
  [rule.groupCode || "*", rule.producerId || "*", String(Math.round(num(rule.purchaseFrom) * 100))]
    .join("|")
    .replace(/\//g, "_");

const toRule = (data: Record<string, unknown>): PricingRule => ({
  groupCode: str(data.groupCode, 40),
  groupName: str(data.groupName),
  producerId: str(data.producerId, 40),
  producerName: str(data.producerName),
  purchaseFrom: num(data.purchaseFrom),
  markupPercent: num(data.markupPercent),
  minMarkup: num(data.minMarkup),
  comment: str(data.comment, 150),
});

export async function listPricingRules(): Promise<PricingRule[]> {
  const snapshot = await getFirebaseAdminDb().collection(PRICING_RULES_COLLECTION).limit(500).get();
  return snapshot.docs
    .map((doc) => toRule(doc.data()))
    .sort(
      (a, b) =>
        (a.groupName || "").localeCompare(b.groupName || "", "uk") ||
        (a.producerName || "").localeCompare(b.producerName || "", "uk") ||
        a.purchaseFrom - b.purchaseFrom
    );
}

export async function savePricingRule(rule: PricingRule, actor: string) {
  await getFirebaseAdminDb()
    .collection(PRICING_RULES_COLLECTION)
    .doc(pricingRuleKey(rule))
    .set({ ...toRule(rule as unknown as Record<string, unknown>), updatedBy: actor, updatedAt: Date.now() });
}

/** Returns false when there was no such rule. */
export async function deletePricingRule(rule: Pick<PricingRule, "groupCode" | "producerId" | "purchaseFrom">) {
  const ref = getFirebaseAdminDb().collection(PRICING_RULES_COLLECTION).doc(pricingRuleKey(rule));
  const existing = await ref.get();
  if (!existing.exists) return false;
  await ref.delete();
  return true;
}

/** Writes only real changes; batches of 400. Never throws. */
export async function recordPriceHistory(entries: PriceHistoryEntry[]) {
  const changed = entries.filter(
    (entry) =>
      entry.price !== entry.previousPrice ||
      entry.purchase !== entry.previousPurchase ||
      entry.promo !== entry.previousPromo
  );
  if (!changed.length) return;
  try {
    const db = getFirebaseAdminDb();
    const at = Date.now();
    for (let start = 0; start < changed.length; start += 400) {
      const batch = db.batch();
      for (const entry of changed.slice(start, start + 400)) {
        batch.set(db.collection(PRICE_HISTORY_COLLECTION).doc(), {
          code: str(entry.code, 40),
          article: str(entry.article, 60),
          price: num(entry.price),
          purchase: num(entry.purchase),
          promo: num(entry.promo),
          previousPrice: num(entry.previousPrice),
          previousPurchase: num(entry.previousPurchase),
          previousPromo: num(entry.previousPromo),
          source: str(entry.source, 50) || "Сайт",
          user: str(entry.user, 120),
          at,
        });
      }
      await batch.commit();
    }
  } catch (error) {
    console.warn("[price-history] write failed:", error instanceof Error ? error.message : error);
  }
}

const toRecord = (data: Record<string, unknown>): PriceHistoryRecord => {
  const at = num(data.at);
  return {
    code: str(data.code, 40),
    article: str(data.article, 60),
    price: num(data.price),
    purchase: num(data.purchase),
    promo: num(data.promo),
    previousPrice: num(data.previousPrice),
    previousPurchase: num(data.previousPurchase),
    previousPromo: num(data.previousPromo),
    source: str(data.source, 50),
    user: str(data.user, 120),
    at,
    date: new Date(at).toISOString(),
  };
};

/**
 * One product (by code or article: equality only, so no composite index is
 * needed — sorted here) or the latest changes since `fromMs`.
 */
export async function listPriceHistory(options: { code?: string; article?: string; fromMs: number; limit: number }) {
  const collection = getFirebaseAdminDb().collection(PRICE_HISTORY_COLLECTION);
  let records: PriceHistoryRecord[];
  if (options.code || options.article) {
    const field = options.code ? "code" : "article";
    const value = options.code || options.article || "";
    const snapshot = await collection.where(field, "==", value).limit(1000).get();
    records = snapshot.docs.map((doc) => toRecord(doc.data())).sort((a, b) => b.at - a.at);
  } else {
    const snapshot = await collection.where("at", ">=", options.fromMs).orderBy("at", "desc").limit(options.limit).get();
    records = snapshot.docs.map((doc) => toRecord(doc.data()));
  }
  return records.slice(0, options.limit);
}
