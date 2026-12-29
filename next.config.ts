import { readFile } from "node:fs/promises";
import { duplicateModelTargets } from "./app/lib/auto-model-redirects";
import { buildPlainSeoSlug } from "./app/lib/seo-slug";
import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";

// Send HTTP 308 before streaming the page shell. A missing build snapshot
// leaves the same eligibility check to the request-time page handler.
async function autoRedirects() {
  const file = process.env.AUTO_MODEL_SITEMAP_SNAPSHOT_PATH || ".cache/auto-model-sitemap.json";
  const snapshot = await readFile(file, "utf8").then(text => JSON.parse(text)).catch(() => null);
  if (!Array.isArray(snapshot?.indexableKeys) || !Array.isArray(snapshot.verifiedKeys)) return [];
  const destinations = new Set<string>(snapshot.indexableKeys);
  const verified = new Set<string>(snapshot.verifiedKeys);
  if (snapshot.verifiedCount != null && snapshot.verifiedCount !== verified.size) return [];
  return Array.from(duplicateModelTargets).flatMap(([key, target]) => {
    const [make, alias] = key.split("::");
    const canonical = make + "::" + target;
    if (!destinations.has(canonical) || !verified.has(canonical)) return [];
    const base = "/auto/" + buildPlainSeoSlug(make) + "/";
    return [{ source: base + buildPlainSeoSlug(alias), destination: base + buildPlainSeoSlug(target), permanent: true }];
  });
}

// Static IPs go stale the moment the dev machine joins a different Wi-Fi/
// hotspot — every past network's address was hardcoded here and each new
// one silently broke LAN testing (Next.js's allowedDevOrigins check rejects
// unknown origins as an anti DNS-rebinding measure). Reading the machine's
// current interfaces means this list is always correct for whatever network
// you're actually on, with no manual upkeep.
const localNetworkAddresses = Object.values(networkInterfaces())
  .flat()
  .filter((iface): iface is NonNullable<typeof iface> => Boolean(iface))
  .filter((iface) => iface.family === "IPv4" && !iface.internal)
  .map((iface) => iface.address);

const buildContentSecurityPolicy = (frameAncestors = "'self'") => [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  `frame-ancestors ${frameAncestors}`,
  "form-action 'self' https:",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://telegram.org https://oauth.telegram.org https://static.liqpay.ua https://apis.google.com https://www.googletagmanager.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://a.plerdy.com https://connect.facebook.net",
  "script-src-elem 'self' 'unsafe-inline' https://telegram.org https://oauth.telegram.org https://static.liqpay.ua https://apis.google.com https://www.googletagmanager.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://a.plerdy.com https://connect.facebook.net",
  "connect-src 'self' https: wss:",
  "frame-src 'self' https://www.facebook.com https://telegram.org https://oauth.telegram.org https://www.google.com https://maps.google.com https://www.google.com.ua https://www.googletagmanager.com https://*.liqpay.ua https://*.firebaseapp.com",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "upgrade-insecure-requests",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  { key: "Cross-Origin-Resource-Policy", value: "same-site" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains; preload" },
  { key: "Content-Security-Policy", value: buildContentSecurityPolicy() },
];

// A heatmap embeds the storefront in the Plerdy dashboard. Only these public
// pages may be framed there, and only by https://app.plerdy.com: CSP
// frame-ancestors enforces that. Plerdy refuses any page that also sends
// X-Frame-Options, so those pages go without it; every other response keeps it.
const heatmapPageHeaders = [
  { key: "Content-Security-Policy", value: buildContentSecurityPolicy("'self' https://app.plerdy.com") },
];
const heatmapPageSources = [
  "/",
  "/katalog",
  "/product/:code",
  "/:section(auto|groups)/:slug?/:detail?",
  "/:section(blog|inform|manufacturers)/:slug?",
  "/authors/partson",
  "/:page(editorial-policy|nove-nadkhodzhennya|oferta|partnership|pidbir-za-vin|telegram)",
];
// The same pages as one negative lookahead (the root needs none: ".+" never
// matches it). Keep both lists in step; scripts/test-plerdy-frames.mjs checks them.
const nonHeatmapPathSource = "/:path((?!(?:katalog|product/[^/]+|(?:auto|groups)(?:/[^/]+){0,2}|(?:blog|inform|manufacturers)(?:/[^/]+)?|authors/partson|editorial-policy|nove-nadkhodzhennya|oferta|partnership|pidbir-za-vin|telegram)$).+)";
const frameOptionsHeader = securityHeaders.filter((header) => header.key === "X-Frame-Options");
const securityHeadersWithoutFrameOptions = securityHeaders.filter((header) => header.key !== "X-Frame-Options");

const isProduction = process.env.NODE_ENV === "production";
const nextDistDir = process.env.NEXT_DIST_DIR || ".next";

const nextConfig: NextConfig = {
  distDir: nextDistDir,
  turbopack: {
    root: process.cwd(),
  },
  poweredByHeader: false,
  compress: true,
  // Product thumbnails are a runtime cache, not application inputs. Without
  // this exclusion Next's file tracer follows the dynamic readFile() path in
  // /product-image/[code] and considers every cached image for inclusion in
  // the server output (10k+ files on a warm development machine).
  outputFileTracingExcludes: {
    "/*": ["./.cache/product-images/**/*", "./.cache/build-inputs/**/*"],
  },
  // Next's in-memory page/route cache (default 50 MB). The prerendered output
  // is on disk anyway; on prod this LRU held ~28 MB of sitemap/route
  // responses in a 576 MB heap that already runs close to its limit.
  cacheMaxMemorySize: 24 * 1024 * 1024,
  experimental: {
    // Note: optimizeCss (critters-based critical CSS inlining) is intentionally
    // NOT enabled — it's only wired into Next's legacy Pages Router rendering
    // path, not the App Router this whole app uses, so it would be a no-op.
    // The global stylesheet is instead built standalone and loaded via
    // preload+async-apply — see scripts/build-static-css.mjs and app/layout.tsx.
    staleTimes: {
      dynamic: 1800,
      static: 7200,
    },
    // firebase/* used to be in this list too. This codebase lazily
    // `import()`s firebase/app, firebase/auth and firebase/firestore from
    // several places (app/lib/firebase-auth-state.ts, LayoutHost.tsx,
    // HeroAccountClient.tsx, Auto.tsx) so they land in their own async
    // webpack chunk rather than the main bundle. Combined with barrel-file
    // optimization, that chunk's `initializeApp` import resolved to an
    // object without the function on it at runtime ("... is not a
    // function"), reproducing on every load, not just a stale dev cache.
    // The tree-shaking win isn't worth breaking firebase init.
    optimizePackageImports: ["lucide-react", "framer-motion"],
    // Next.js auto-detects CPU count and spawns that many static-generation
    // workers (each rendering pages concurrently, each making its own live
    // 1C calls). The production VPS has only 1-2GB RAM total, and the live
    // PM2 processes (800MB + 200MB caps, see ecosystem.config.js) keep
    // running and serving traffic during a build — there's very little
    // headroom left for parallel render workers on top of that. Serializing
    // to one worker trades a longer build for not starving the box (this is
    // what dropped the SSH session mid-deploy at the default worker count).
    // Only forced on the production server (set BUILD_CPUS=1 there) — capping
    // it unconditionally made local builds (many more cores available)
    // dramatically slower for no benefit, some pages taking 60s+ each.
    ...(process.env.BUILD_CPUS
      ? { cpus: Math.max(1, Number(process.env.BUILD_CPUS) || 1) }
      : {}),
  },
  webpack(config, { dev }) {
    // Native filesystem events are considerably cheaper on a local disk.
    // Polling remains available explicitly through `npm run dev:poll` for
    // Docker/network volumes where native events may not arrive.
    if (dev && process.env.FORCE_DEV_POLLING === "1") {
      config.watchOptions = {
        ...(config.watchOptions || {}),
        aggregateTimeout: 180,
        ignored: ["**/.git/**", "**/.next/**", "**/.next-dev/**", "**/node_modules/**"],
        poll: 1000,
      };
    }

    return config;
  },
  allowedDevOrigins: ["localhost", "127.0.0.1", ...localNetworkAddresses],
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "storage.googleapis.com", pathname: "/**" },
      { protocol: "https", hostname: "firebasestorage.googleapis.com", pathname: "/**" },
    ],
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 31536000,
    qualities: [58, 60, 62, 70, 72, 74, 75, 80, 85, 90],
    deviceSizes: [360, 420, 512, 640, 768, 1024, 1280, 1536, 1920],
    imageSizes: [32, 48, 64, 96, 128, 192, 256, 320],
    localPatterns: [
      // Keep default strict behavior for regular local images (no query string).
      { pathname: "/**", search: "" },
      // Allow article hint query for dynamic product image endpoint.
      { pathname: "/product-image/**" },
      // HeroIntroCard appends a `?v=<updatedAt>` cache-busting query when
      // rendering a blog post's cover through this endpoint (see
      // app/components/HeroIntroCard.tsx) — without this entry that request
      // fails the strict `search: ""` rule above.
      { pathname: "/api/blog/og-image/**" },
    ],
  },
  async redirects() {
    return [
      ...(await autoRedirects()),
      {
        source: "/inform",
        destination: "/inform/delivery",
        permanent: true,
      },
      // These three used to duplicate entries already covered by
      // groups-/manufacturers-/other-pages-sitemap.xml and were dropped from
      // the sitemap index (see app/lib/sitemap-sections.ts) — redirect any
      // stale GSC submissions or backlinks to the index instead of a 404.
      {
        source: "/sitemap-pages.xml",
        destination: "/sitemap.xml",
        permanent: true,
      },
      {
        source: "/sitemap-categories.xml",
        destination: "/sitemap.xml",
        permanent: true,
      },
      {
        source: "/sitemap-brands.xml",
        destination: "/sitemap.xml",
        permanent: true,
      },
    ];
  },
  async headers() {
    if (!isProduction) {
      return [];
    }

    return [
      {
        source: "/fonts/:path*",
        headers: [
          ...securityHeaders,
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        // Content-hashed by scripts/build-static-css.mjs — safe to cache
        // forever since a new build always produces a new filename.
        source: "/styles/:sheet(site|home|deferred).:hash([0-9a-f]{10}).css",
        headers: [
          ...securityHeaders,
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        // Each critical subset has its own content hash.
        // Reuse them across visits instead of revalidating the first-paint CSS.
        source: "/styles/critical-:target(home|catalog|directory|auto|groups|manufacturers|arrivals|partnership|inform|product|blog).:hash([0-9a-f]{10}).css",
        headers: [
          ...securityHeaders,
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        // Static files only: /product-image/<code>/<kind>/<name>.webp and
        // /price-photo/<code>/<n>.jpg are routes whose photo can be replaced
        // under the same URL, so they keep the route's own short
        // Cache-Control instead of a year-long one.
        source: "/:file((?!_next|product-image/|price-photo/)[^?#]*\\.(?:png|jpg|jpeg|webp|avif|svg|ico|webmanifest))",
        headers: [
          ...securityHeaders,
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/(.*)",
        headers: securityHeadersWithoutFrameOptions,
      },
      {
        source: nonHeatmapPathSource,
        headers: frameOptionsHeader,
      },
      // The last matching header wins. Leave private routes, APIs and assets
      // with the default policy even if new routes are added in the future.
      ...heatmapPageSources.map((source) => ({ source, headers: heatmapPageHeaders })),
      // Admin "Зміна" panel scans barcodes with the phone camera; every other
      // page keeps camera=().
      {
        source: "/admin/zmina",
        headers: [{ key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" }],
      },
      // Override CORP last, only on public social images. Third-party previews
      // embed them with <img>. Keep same-site on HTML, private APIs and scripts.
      ...[
        "/opengraph-partson-v4.jpg",
        "/partson-mark-v3.webp",
        "/images/partnership-workshop-v1.webp",
        "/telegram/bot-welcome.png",
        "/:section(auto|groups|inform)/:slug/:kind(opengraph-image|twitter-image)/card",
        "/:section(auto|groups)/:slug/:detail/:kind(opengraph-image|twitter-image)/card",
        "/product-image/:code/:ratio(photo|16x9)/:file.webp",
        "/Brands/:file.:ext(png|jpg|jpeg|webp|PNG|JPG|JPEG|WEBP)",
        "/images/blog/editorial-v1/:file-1200.webp",
        "/api/blog/og-image/:slug",
      ].map((source) => ({
        source,
        headers: [{ key: "Cross-Origin-Resource-Policy", value: "cross-origin" }],
      })),
    ];
  },
};

async function buildConfig(): Promise<NextConfig> {
  if (process.env.ANALYZE === "true") {
    const { default: withBundleAnalyzer } = await import("@next/bundle-analyzer");
    return withBundleAnalyzer({ enabled: true, openAnalyzer: false })(nextConfig);
  }
  return nextConfig;
}

export default buildConfig();
