"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";

/** The homepage loads its smaller complete sheet. A client-side navigation
 * to another route hoists the full site sheet before revealing that route. */
export default function RouteStylesheet({ href }: { href: string }) {
  const pathname = usePathname();
  // The document loader already owns the initial sheet. A second React link
  // would make the full CSS render-blocking even alongside the critical CSS.
  const [initialPath] = useState(pathname);
  return initialPath === "/" && pathname && pathname !== "/"
    ? <link rel="stylesheet" href={href} precedence="site" />
    : null;
}
