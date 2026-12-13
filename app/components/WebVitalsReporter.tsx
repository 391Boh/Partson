"use client";

import { useReportWebVitals } from "next/web-vitals";
import { pushAnalyticsEvent } from "app/lib/gtm";

// A new callback on re-render would subscribe to the buffered metrics again.
const reportMetric: Parameters<typeof useReportWebVitals>[0] = (metric) => {
  const normalizedValue =
    metric.name === "CLS"
      ? Math.round(metric.value * 1000)
      : Math.round(metric.value);

  pushAnalyticsEvent("web_vitals", {
    metric_name: metric.name,
    metric_navigation_type: metric.navigationType,
    value: normalizedValue,
    metric_value: metric.value,
    metric_id: metric.id,
    metric_delta: metric.delta,
    metric_rating: metric.rating,
    non_interaction: true,
  });
};

export function WebVitalsReporter() {
  useReportWebVitals(reportMetric);
  return null;
}
