"use client";

import { ChevronRight, ShieldCheck } from "lucide-react";
import { openVinRequest } from "app/lib/vin-request";

// Header opens a guest VIN request or the signed-in customer's saved VINs.
export default function HeroVinCheckButton() {
  return (
    <button
      type="button"
      onClick={openVinRequest}
      className="home-part-path"
    >
      <span className="home-part-path-icon">
        <ShieldCheck size={20} strokeWidth={2} aria-hidden="true" />
      </span>
      <span className="home-part-path-text">
        <span className="home-part-path-title">Перевірте за VIN</span>
        <span className="home-part-path-hint">Точний підбір</span>
      </span>
      <ChevronRight className="home-part-path-arrow" size={18} strokeWidth={2} aria-hidden="true" />
    </button>
  );
}
