import { Suspense } from "react";
import { getHomeBlogHighlights } from "app/lib/home-blog-preview-cache";
import { resolveWithTimeout } from "app/lib/resolve-with-timeout";
import { informationSections } from "app/inform/section-config";
import type { HomeHighlight } from "app/lib/home-highlights";
import HomeHighlightsSlider from "./HomeHighlightsSlider";

async function InitialHighlights({ services }: { services: HomeHighlight[] }) {
  // A cold database read must not hold the HTML stream (and DOMContentLoaded,
  // full stylesheet and deferred sections) open for up to eight seconds.
  // The preview reader retains its shared pending promise: client recovery
  // joins that read instead of starting another database query.
  const articles = await resolveWithTimeout(getHomeBlogHighlights, [], 500);
  return <HomeHighlightsSlider services={services} initialArticles={articles} serverResolved />;
}

export default function HomeHighlightsSection() {
  const services: HomeHighlight[] = informationSections.flatMap((section) =>
    section.homeFeature ? [{
      id: `service-${section.key}`,
      kind: "service" as const,
      title: section.pageHeading,
      description: section.contentLead,
      href: `/inform/${section.key}`,
      image: section.homeFeature.image,
      imageAlt: section.homeFeature.imageAlt,
      meta: section.subtitle,
      action: "Дізнатися про послугу",
    }] : []
  );

  return (
    <Suspense fallback={<HomeHighlightsSlider services={services} pending />}>
      <InitialHighlights services={services} />
    </Suspense>
  );
}
