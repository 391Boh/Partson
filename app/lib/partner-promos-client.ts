"use client";

import { useEffect, useState } from "react";

import { getFirebaseAuthSnapshot, waitForFirebaseAuthReady } from "./firebase-auth-state";

// All active promo prices for the signed-in partner, from /api/partner-promos
// (token-checked). Kept for 10 minutes per user in localStorage — the same
// policy as the product page's per-item partner price cache — so a partner
// sees the promo price at once on every product page and recommendation card,
// even on the first visit to that product. The product page still confirms
// its own item live in the background.
export type PartnerPromo = { euro: number; uah: number | null };
export type PartnerPromos = { isPartner: boolean; promos: Record<string, PartnerPromo> };

const STORAGE_PREFIX = "partson:v1:partner-promos:";
const TTL_MS = 1000 * 60 * 10;
const EVENT = "partson:partnerPromos";
let pending: Promise<PartnerPromos | null> | null = null;

const storedUid = () => {
  try {
    return window.localStorage.getItem("user_id") || "";
  } catch {
    return "";
  }
};

/** The cached map for the stored user, or null (no user, expired, unreadable). */
export function readPartnerPromos(): PartnerPromos | null {
  if (typeof window === "undefined") return null;
  const uid = storedUid();
  if (!uid) return null;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_PREFIX + uid) || "null") as (PartnerPromos & { t?: number }) | null;
    if (!parsed || typeof parsed.t !== "number" || Date.now() - parsed.t > TTL_MS) return null;
    return { isPartner: parsed.isPartner === true, promos: parsed.isPartner ? parsed.promos || {} : {} };
  } catch {
    return null;
  }
}

/** Fetch (or reuse) the map; resolves null for a signed-out visitor. */
export function loadPartnerPromos(force = false): Promise<PartnerPromos | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (!force) {
    const cached = readPartnerPromos();
    if (cached) return Promise.resolve(cached);
  }
  if (pending) return pending;
  pending = (async () => {
    const { user } = await waitForFirebaseAuthReady();
    if (!user) return null;
    const token = await user.getIdToken();
    const response = await fetch("/api/partner-promos", {
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as Partial<PartnerPromos>;
    if (getFirebaseAuthSnapshot().user?.uid !== user.uid) return null;
    const value: PartnerPromos = { isPartner: payload.isPartner === true, promos: payload.isPartner ? payload.promos || {} : {} };
    try {
      window.localStorage.setItem(STORAGE_PREFIX + user.uid, JSON.stringify({ ...value, t: Date.now() }));
    } catch {
      // Storage blocked: the in-memory value still applies.
    }
    window.dispatchEvent(new CustomEvent(EVENT, { detail: value }));
    return value;
  })()
    .catch(() => null)
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** The partner promo for an item, matched by its code or article. */
export function findPartnerPromo(map: PartnerPromos | null, keys: ReadonlyArray<string | null | undefined>): PartnerPromo | null {
  if (!map?.isPartner) return null;
  for (const key of keys) {
    const normalized = (key || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (normalized && map.promos[normalized]) return map.promos[normalized];
  }
  return null;
}

/** Subscribes a component to the partner promo map (null until known). */
export function usePartnerPromos(enabled = true): PartnerPromos | null {
  const [value, setValue] = useState<PartnerPromos | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const cached = readPartnerPromos();
    if (cached) setValue(cached);
    if (storedUid()) {
      void loadPartnerPromos().then((next) => {
        if (active && next) setValue(next);
      });
    }
    const onUpdate = (event: Event) => {
      const detail = (event as CustomEvent<PartnerPromos>).detail;
      if (active && detail) setValue(detail);
    };
    const onAuth = (event: Event) => {
      const uid = (event as CustomEvent<{ uid?: string | null }>).detail?.uid;
      if (!uid) {
        setValue(null);
        return;
      }
      void loadPartnerPromos().then((next) => {
        if (active) setValue(next);
      });
    };
    window.addEventListener(EVENT, onUpdate);
    window.addEventListener("partson:authStateChange", onAuth);
    return () => {
      active = false;
      window.removeEventListener(EVENT, onUpdate);
      window.removeEventListener("partson:authStateChange", onAuth);
    };
  }, [enabled]);
  return value;
}
