import type { Metadata } from "next";

import ShiftPanel from "./ShiftPanel";

export const metadata: Metadata = {
  title: "Зміна · PartsON",
  robots: { index: false, follow: false },
};

// Admin-only in-store sale panel. The page is a static shell; every action
// goes through /api/admin/shift, which checks the admin token.
export default function ShiftPage() {
  return <ShiftPanel />;
}
