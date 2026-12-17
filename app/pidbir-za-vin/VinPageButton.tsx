"use client";

import { Fingerprint } from "lucide-react";
import { openVinRequest } from "app/lib/vin-request";

// Opens the same VIN request window the header and catalog use: it sends the
// request to the manager and pushes the generate_lead event to GTM.
export default function VinPageButton({ label = "Надіслати VIN-код" }: { label?: string }) {
  return (
    <button
      type="button"
      onClick={openVinRequest}
      className="inline-flex min-h-12 items-center justify-center gap-2.5 rounded-[14px] bg-sky-700 px-5 text-[15px] font-bold text-white shadow-[0_12px_26px_rgba(3,105,161,0.24)] transition-colors duration-200 hover:bg-sky-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 focus-visible:ring-offset-2 cursor-pointer"
    >
      <Fingerprint size={18} aria-hidden />
      {label}
    </button>
  );
}
