"use client";

import { usePathname } from "next/navigation";

/** The homepage loads its smaller complete sheet. A client-side navigation
 * to another route hoists the full site sheet before revealing that route. */
export default function RouteStylesheet({ href }: { href: string }) {
  const pathname = usePathname();
  return pathname && pathname !== "/"
    ? <link rel="stylesheet" href={href} precedence="site" />
    : null;
}
