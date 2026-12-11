import { NextRequest, NextResponse } from "next/server";

import { verifyAdminRequest } from "app/api/_lib/admin-auth";
import { verifyPartnerRequest } from "app/api/_lib/partner-auth";
import { fetchConfirmedEuroRate, listSnapshotPromoPrices, toPriceUah } from "app/lib/catalog-server";

export const dynamic = "force-dynamic";

// All active promo prices for a verified partner (or admin) in one small
// response (~200 items), so product pages and recommendation cards can show
// the partner price immediately. The product page still re-confirms its own
// item live in the background (/api/product-price?mode=partner).
export async function GET(request: NextRequest) {
  const [partner, admin] = await Promise.all([
    verifyPartnerRequest(request).catch(() => null),
    verifyAdminRequest(request).catch(() => null),
  ]);
  if (!partner && !admin) {
    return NextResponse.json({ isPartner: false, promos: {} }, { status: 200, headers: { "cache-control": "no-store" } });
  }
  const [euroPrices, euroRate] = await Promise.all([
    listSnapshotPromoPrices().catch(() => ({} as Record<string, number>)),
    fetchConfirmedEuroRate().catch(() => null),
  ]);
  const promos: Record<string, { euro: number; uah: number | null }> = {};
  for (const [key, euro] of Object.entries(euroPrices)) {
    promos[key] = { euro, uah: euroRate != null ? toPriceUah(euro, euroRate) : null };
  }
  return NextResponse.json({ isPartner: true, promos }, { status: 200, headers: { "cache-control": "private, no-store" } });
}
