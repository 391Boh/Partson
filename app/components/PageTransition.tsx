import type { ReactNode } from "react";

// Route content wrapper. It used to fade every client navigation in from
// 72 % opacity, which read as a blink on each page change: the new page is
// shown as soon as it is ready instead. Information pages keep their React
// view transitions (InformationPageClient); styles still target
// .route-transition-shell.
export default function PageTransition({ children }: { children: ReactNode }) {
  return <div className="route-transition-shell">{children}</div>;
}
