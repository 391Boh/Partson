// Explicit offline suites: live 1C create/edit/image probes are deliberately
// separate from regression tests and never run against production by default.
export const suites = {
  unit: [
    "firebase-auth-initialization", "firebase-auth-dependencies", "route-prefetch", "home-stylesheet-startup", "manufacturer-counts-client", "manufacturer-search",
    "user-profile-store", "vin-request", "admin-notification-counts", "admin-notification-client", "admin-shift", "pax-bridge", "style-splitting", "build-snapshots", "new-arrivals-build-inputs", "recommendation-prices",
    "catalog-request-lifecycle", "catalog-prefetch-freshness", "catalog-photo-filter", "catalog-page-seo",
    "catalog-name-sort", "catalog-priced-first", "catalog-analog-index", "catalog-snapshot-memory",
    "search-relevance", "catalog-search", "search-article-slashes", "group-suffix-redirects", "search-suggestion-payload", "group-seo-freshness", "groups-discovery", "catalog-content-seo",
    "catalog-codes-batch", "catalog-count", "product-stock", "product-admin-mutations", "onec-write-outcome", "catalog-csv",
    "product-form-validation", "product-params", "vehicle-fitment", "vehicle-model-search", "fitment-editor-data", "auto-search-snapshot",
    "site-url", "plerdy-frames", "ai-discovery", "indexnow-input", "product-sitemap-canonical", "product-sitemap-generations", "page-sitemaps", "euro-rate-client", "marketing-attribution", "analytics-events", "onec-client", "onec-stock-cache",
    "partner-grants", "partner-prices-route", "partner-status-cache", "profile-appearance-api",
    "order-cancel", "admin-order-analytics", "admin-chat-activity", "admin-catalog-price-loading", "catalog-euro-readiness",
    "home-blog-cache", "home-highlights-stream", "home-blog-cover", "blog-seo", "product-google-pricing", "merchant-feed-refresh", "merchant-feed-images", "product-seo-images", "product-image-sitemap", "product-image-final-miss", "server-cache-bounds", "catalog-image-progress", "onec-request-economy", "product-seo-copy", "car-model-aliases", "manufacturer-seo", "seo-logo-cards", "warm-pages", "vitol-feed", "first-accepted", "auto-model-images",
  ].map((name) => `scripts/test-${name}.mjs`),
  browser: ["home-auth-layout", "home-scroll-paint", "home-deferred-loading", "home-reveal-stability", "home-search-loading", "footer-loading", "store-embed-loading", "partnership-layout", "auth-window", "profile-appearance", "order-rewards", "customer-windows", "admin-window-drag", "admin-overview", "admin-shift-panel", "admin-catalog-import", "admin-group-move-undo", "product-edit-modal", "order-tracking", "deferred-stylesheet", "catalog-rendering", "catalog-price-visibility", "catalog-layout-stability", "catalog-image-paint", "product-card-responsive", "product-card-back-tabs", "recommendation-layout", "directory-hero", "directory-collections", "navigation-progress"]
    .map((name) => `scripts/test-${name}.mjs`),
  smoke: ["ai-discovery-http", "guest-checkout", "page-navigation", "scroll-continuity", "page-startup-economy", "product-navigation-stability", "catalog-pagination", "catalog-details-click", "catalog-filters", "responsive-layout", "home-mobile-pickers", "home-picker-layout", "home-picker-hydration", "page-loading-stability", "directory-pages", "catalog-content-pages"]
    .map((name) => `scripts/test-${name}.mjs`),
};
