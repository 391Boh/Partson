"use client";

import { useEffect, useMemo, useState } from "react";
import { useFirebaseAuthState } from "./firebase-auth-state";
import { loadRecommendationPrices, type RecommendationPrice, type RecommendationPriceItem } from "./recommendation-prices-client";
import { findPartnerPromo, usePartnerPromos } from "./partner-promos-client";

type Snapshot = { key: string; uid: string; prices: Record<string, RecommendationPrice> };
const EMPTY: Record<string, RecommendationPrice> = {};

/** Shared by analogs, similar items and browsing history. Public prices never
 * wait for auth; protected results only apply to the currently restored uid. */
export function useRecommendationPrices(items: RecommendationPriceItem[], enabled = true) {
  const auth = useFirebaseAuthState();
  const key = JSON.stringify(items.map(item => ({
    code: typeof item.code === "string" ? item.code : "",
    article: typeof item.article === "string" ? item.article : "",
  })).sort((a, b) => a.code.localeCompare(b.code)));
  const requests = useMemo<RecommendationPriceItem[]>(() => JSON.parse(key), [key]);
  const [publicPrices, setPublicPrices] = useState<Snapshot | null>(null);
  const [partnerPrices, setPartnerPrices] = useState<Snapshot | null>(null);
  const user = auth.ready ? auth.user : null;
  useEffect(() => {
    if (!enabled || !requests.length) return;
    let cancelled = false;
    void loadRecommendationPrices(requests, null).then(prices => {
      if (!cancelled) setPublicPrices({ key, uid: "", prices });
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [key, requests, enabled]);
  useEffect(() => {
    if (!enabled || !requests.length || !user) return;
    let cancelled = false;
    void loadRecommendationPrices(requests, user).then(prices => {
      if (!cancelled) setPartnerPrices({ key, uid: user.uid, prices });
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [key, requests, enabled, user]);
  const partnerPromos = usePartnerPromos(enabled);
  const confirmed = partnerPrices?.key === key && user && partnerPrices.uid === user.uid ? partnerPrices.prices : null;
  const base = confirmed ?? (publicPrices?.key === key ? publicPrices.prices : EMPTY);
  return useMemo(() => {
    // Until the per-item partner prices arrive, the partner's promo map
    // (one request per 10 min) already shows each promo price.
    if (confirmed || !partnerPromos?.isPartner) return base;
    const merged: Record<string, RecommendationPrice> = { ...base };
    for (const item of requests) {
      const code = typeof item.code === "string" ? item.code.trim() : "";
      const article = typeof item.article === "string" ? item.article.trim() : "";
      const stateKey = code || article;
      const promo = findPartnerPromo(partnerPromos, [code, article]);
      if (!stateKey || !promo) continue;
      const current = merged[stateKey];
      // Wait for the public row: it carries the regular price the card strikes through.
      if (!current) continue;
      const regular = current.priceEuro;
      if (regular !== null && promo.euro >= regular) continue;
      merged[stateKey] = {
        priceEuro: regular,
        promoPriceEuro: promo.euro,
        hasPromo: true,
        promoPercent: current.promoPercent,
        isPartner: true,
      };
    }
    return merged;
  }, [base, confirmed, partnerPromos, requests]);
}
