// Reproducible, cold-browser lab. blockingTimeMs is observed post-FCP
// blocking over this capture window; it is not Lighthouse's simulated TBT.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "./test-browser.mjs";

const origin = process.env.TEST_ORIGIN || "http://localhost:3100";
const output = process.env.PERF_OUTPUT || "output/tbt/startup";
const widths = (process.env.PERF_WIDTHS || "390,1440").split(",").map(Number);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const width of widths) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.addCookies(["partson_analytics_consent", "partson_advertising_consent"]
      .map(name => ({ name, value: "denied", url: origin })));
    await context.addInitScript(() => {
      window.startup = { lcp: 0, cls: 0, tasks: [] };
      for (const type of ["largest-contentful-paint", "layout-shift", "longtask"]) {
        new PerformanceObserver(list => list.getEntries().forEach(entry => {
          if (type === "largest-contentful-paint") window.startup.lcp = entry.startTime;
          if (type === "layout-shift" && !entry.hadRecentInput) window.startup.cls += entry.value;
          if (type === "longtask") window.startup.tasks.push({ start: entry.startTime, duration: entry.duration });
        })).observe({ type, buffered: true });
      }
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", response => {
      if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`);
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false, latency: 70, downloadThroughput: 750 * 1024, uploadThroughput: 250 * 1024,
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.start");
    const events = [];
    cdp.on("Tracing.dataCollected", result => events.push(...result.value));
    await cdp.send("Tracing.start", { categories: "devtools.timeline,blink,blink.user_timing,disabled-by-default-devtools.timeline", transferMode: "ReportEvents" });
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(6000);
    const metrics = await page.evaluate(() => {
      const resources = performance.getEntriesByType("resource");
      const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime || 0;
      return {
        fcp, ...window.startup,
        blockingTimeMs: window.startup.tasks.reduce((total, task) => total + Math.max(0, task.duration - Math.max(50, fcp - task.start)), 0),
        resources: resources.filter(entry => /\.(?:js|css)(?:\?|$)/.test(entry.name)).map(entry => ({
          url: entry.name, bytes: entry.encodedBodySize, duration: entry.duration,
        })),
      };
    });
    const { profile } = await cdp.send("Profiler.stop");
    const done = new Promise(resolve => cdp.once("Tracing.tracingComplete", resolve));
    await cdp.send("Tracing.end");
    await done;
    await writeFile(`${output}/${width}.trace.json`, JSON.stringify({ traceEvents: events }));
    await writeFile(`${output}/${width}.cpuprofile`, JSON.stringify(profile));
    await writeFile(`${output}/${width}.json`, JSON.stringify({ origin, width, cpu: 4, latency: 70, ...metrics, errors }, null, 2));
    console.log(JSON.stringify({ width, fcp: metrics.fcp, lcp: metrics.lcp, cls: metrics.cls, blockingTimeMs: metrics.blockingTimeMs, tasks: metrics.tasks, errors }));
    if (errors.length) process.exitCode = 1;
    await context.close();
  }
} finally { await browser.close(); }
