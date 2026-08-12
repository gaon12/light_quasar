import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const extensionDir = path.join(rootDir, "extension");
const reportsDir = path.join(rootDir, "reports");
const targetUrl = process.env.QZ_URL || "https://quasarzone.com/";
const targetUrls = (process.env.QZ_URLS || targetUrl)
  .split(",")
  .map((url) => url.trim())
  .filter(Boolean);
const args = new Set(process.argv.slice(2));
const headed = args.has("--headed");
const fast = args.has("--fast");
const headless = !headed;

const waitMs = fast ? 3500 : 9000;
const viewport = { width: 1366, height: 900, deviceScaleFactor: 1 };

const browserPath =
  process.env.PUPPETEER_EXECUTABLE_PATH || (await findBrowser());
if (!browserPath) {
  throw new Error(
    "Chrome or Edge was not found. Set PUPPETEER_EXECUTABLE_PATH to your browser exe path.",
  );
}

await fs.mkdir(reportsDir, { recursive: true });

const reports = [];
const reportPath = path.join(reportsDir, `profile-${Date.now()}.json`);
for (const url of targetUrls) {
  try {
    const baseline = await runProfile("baseline", {
      withExtension: false,
      url,
    });
    const light = await runProfile("light-quasar", {
      withExtension: true,
      url,
    });
    const summary = makeSummary(baseline, light);
    reports.push({ url, baseline, light, summary });
  } catch (error) {
    reports.push({ url, error: error.message });
    console.warn(`Profile failed for ${url}: ${error.message}`);
  }

  await writeReport(reportPath, reports);
}

const payload = await writeReport(reportPath, reports);

console.log(`Report: ${reportPath}`);
for (const report of reports.filter((report) => report.summary)) {
  console.log(`\nURL: ${report.url}`);
  console.table(report.summary);
}
if (payload.rollup) {
  console.log("\nRollup:");
  console.table(payload.rollup);
}

if (reports.some((report) => report.error)) {
  console.log("\nFailed URLs:");
  console.table(
    reports
      .filter((report) => report.error)
      .map(({ url, error }) => ({ url, error })),
  );
}

async function writeReport(reportPath, reports) {
  const completed = reports.filter((report) => report.summary);
  const payload =
    targetUrls.length === 1
      ? { targetUrl: targetUrls[0], waitMs, ...reports[0] }
      : {
          targetUrls,
          waitMs,
          reports,
          rollup: completed.length > 0 ? makeRollup(completed) : [],
        };

  await fs.writeFile(reportPath, JSON.stringify(payload, null, 2));
  return payload;
}

async function runProfile(label, { withExtension, url }) {
  console.log(`Starting ${label} profile for ${url}...`);
  const userDataDir = await fs.mkdtemp(
    path.join(os.tmpdir(), `light-quasar-${label}-`),
  );
  const launchArgs = [
    "--disable-background-networking",
    "--disable-default-apps",
    "--disable-features=Translate,OptimizationHints",
    "--disable-sync",
    "--metrics-recording-only",
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1366,900",
  ];

  if (withExtension) {
    launchArgs.push(`--disable-extensions-except=${extensionDir}`);
    launchArgs.push(`--load-extension=${extensionDir}`);
  }

  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: browserPath,
      headless,
      args: launchArgs,
      defaultViewport: viewport,
      userDataDir,
      timeout: 60000,
    });

    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    await page.setCacheEnabled(false);

    const client = await page.target().createCDPSession();
    await client.send("Performance.enable");
    await client.send("Network.enable");

    const resourceStats = [];
    page.on("response", async (response) => {
      const request = response.request();
      const headers = response.headers();
      const encoded = Number(headers["content-length"] || 0);
      resourceStats.push({
        url: response.url(),
        type: request.resourceType(),
        status: response.status(),
        encoded,
      });
    });

    const started = performance.now();
    await page
      .goto(url, { waitUntil: "domcontentloaded", timeout: 60000 })
      .catch(async (error) => {
        console.warn(`Navigation warning for ${url}: ${error.message}`);
        await delay(2000);
      });
    await page
      .waitForNetworkIdle({ idleTime: 1200, timeout: 30000 })
      .catch(() => {});
    await delay(waitMs);

    const [metrics, domStats, runtimeStats, navTiming] = await Promise.all([
      client.send("Performance.getMetrics"),
      collectDomStats(page),
      collectRuntimeStats(page),
      collectNavigationTiming(page),
    ]);

    const screenshotPath = path.join(reportsDir, `${label}.png`);
    let screenshot = screenshotPath;
    await page
      .screenshot({ path: screenshotPath, fullPage: false, timeout: 15000 })
      .catch((error) => {
        screenshot = null;
        console.warn(
          `Screenshot warning for ${label} ${url}: ${error.message}`,
        );
      });
    await page.close().catch(() => {});

    const elapsedMs = Math.round(performance.now() - started);
    console.log(`Finished ${label} profile for ${url}.`);

    return {
      label,
      elapsedMs,
      screenshotPath: screenshot,
      metrics: normalizeMetrics(metrics.metrics),
      domStats,
      runtimeStats,
      navTiming,
      resourceStats: summarizeResources(resourceStats),
    };
  } finally {
    if (browser) await closeBrowser(browser);
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function collectDomStats(page) {
  return page.evaluate(() => {
    const all = [...document.querySelectorAll("*")];
    const byTag = {};
    const cost = {
      animated: 0,
      filtered: 0,
      shadowed: 0,
      fixed: 0,
      contained: 0,
      contentVisibilityAuto: 0,
      skeletons: document.querySelectorAll(
        ".qzl-skeleton, .qzl-lazy-slot:empty",
      ).length,
      costGuarded: document.querySelectorAll(
        ".qzl-cost-guard, .qzl-native-cost-guard",
      ).length,
      nativeSlots: document.querySelectorAll(".qzl-native-slot").length,
    };

    for (const element of all) {
      byTag[element.tagName.toLowerCase()] =
        (byTag[element.tagName.toLowerCase()] || 0) + 1;
      const style = getComputedStyle(element);
      const backdropFilter =
        style.backdropFilter || style.webkitBackdropFilter || "none";
      if (
        style.animationName !== "none" ||
        parseFloat(style.animationDuration) > 0
      )
        cost.animated += 1;
      if (style.filter !== "none" || backdropFilter !== "none")
        cost.filtered += 1;
      if (style.boxShadow !== "none" || style.textShadow !== "none")
        cost.shadowed += 1;
      if (style.position === "fixed" || style.position === "sticky")
        cost.fixed += 1;
      if (style.contain !== "none") cost.contained += 1;
      if (style.contentVisibility === "auto") cost.contentVisibilityAuto += 1;
    }

    return {
      nodes: all.length,
      images: document.images.length,
      iframes: document.querySelectorAll("iframe").length,
      scripts: document.scripts.length,
      stylesheets: document.styleSheets.length,
      qzLiteBlocks: document.querySelectorAll(
        ".qz-lite-skip-render, .qz-lite-list-block",
      ).length,
      lazyImages: document.querySelectorAll("img[loading='lazy']").length,
      pendingLazyImages: document.querySelectorAll("img[data-src]").length,
      loadedLazyImages: document.querySelectorAll("img.qzl-loaded").length,
      lazyIframes: document.querySelectorAll("iframe[loading='lazy']").length,
      cost,
      byTag,
    };
  });
}

async function collectRuntimeStats(page) {
  return page.evaluate(() => {
    const memory = performance.memory
      ? {
          jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
          totalJSHeapSize: performance.memory.totalJSHeapSize,
          usedJSHeapSize: performance.memory.usedJSHeapSize,
        }
      : null;

    return {
      memory,
      longTasks: performance.getEntriesByType("longtask").length,
      resources: performance.getEntriesByType("resource").length,
    };
  });
}

async function collectNavigationTiming(page) {
  return page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    if (!nav) return null;

    return {
      domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd),
      loadMs: Math.round(nav.loadEventEnd),
      transferSize: nav.transferSize,
      encodedBodySize: nav.encodedBodySize,
      decodedBodySize: nav.decodedBodySize,
    };
  });
}

function normalizeMetrics(metrics) {
  return Object.fromEntries(
    metrics.map(({ name, value }) => [name, Number(value.toFixed(3))]),
  );
}

function summarizeResources(resources) {
  const byType = {};
  let encoded = 0;

  for (const resource of resources) {
    encoded += resource.encoded;
    byType[resource.type] ||= { count: 0, encoded: 0 };
    byType[resource.type].count += 1;
    byType[resource.type].encoded += resource.encoded;
  }

  return {
    count: resources.length,
    encoded,
    byType,
  };
}

function makeSummary(before, after) {
  const rows = [
    ["DOM nodes", before.domStats.nodes, after.domStats.nodes],
    ["Lazy images", before.domStats.lazyImages, after.domStats.lazyImages],
    [
      "Pending lazy images",
      before.domStats.pendingLazyImages,
      after.domStats.pendingLazyImages,
    ],
    [
      "Loaded lazy images",
      before.domStats.loadedLazyImages,
      after.domStats.loadedLazyImages,
    ],
    ["Lazy iframes", before.domStats.lazyIframes, after.domStats.lazyIframes],
    [
      "Animated style candidates",
      before.domStats.cost.animated,
      after.domStats.cost.animated,
    ],
    [
      "Filter style candidates",
      before.domStats.cost.filtered,
      after.domStats.cost.filtered,
    ],
    [
      "Shadow style candidates",
      before.domStats.cost.shadowed,
      after.domStats.cost.shadowed,
    ],
    [
      "Cost guarded elements",
      before.domStats.cost.costGuarded,
      after.domStats.cost.costGuarded,
    ],
    [
      "Native virtual slots",
      before.domStats.cost.nativeSlots,
      after.domStats.cost.nativeSlots,
    ],
    [
      "Lite render blocks",
      before.domStats.qzLiteBlocks,
      after.domStats.qzLiteBlocks,
    ],
    [
      "JS heap used",
      before.metrics.JSHeapUsedSize,
      after.metrics.JSHeapUsedSize,
    ],
    ["Layout count", before.metrics.LayoutCount, after.metrics.LayoutCount],
    [
      "Recalc style count",
      before.metrics.RecalcStyleCount,
      after.metrics.RecalcStyleCount,
    ],
    [
      "Script duration",
      before.metrics.ScriptDuration,
      after.metrics.ScriptDuration,
    ],
    ["Task duration", before.metrics.TaskDuration, after.metrics.TaskDuration],
    ["Resources", before.resourceStats.count, after.resourceStats.count],
    [
      "Encoded resource bytes",
      before.resourceStats.encoded,
      after.resourceStats.encoded,
    ],
  ];

  return rows.map(([metric, baselineValue, lightValue]) => ({
    metric,
    baseline: formatValue(baselineValue),
    light: formatValue(lightValue),
    change: formatChange(baselineValue, lightValue),
  }));
}

function makeRollup(reports) {
  const rows = [
    ["DOM nodes", (r) => r.domStats.nodes],
    ["JS heap used", (r) => r.metrics.JSHeapUsedSize],
    ["Layout count", (r) => r.metrics.LayoutCount],
    ["Recalc style count", (r) => r.metrics.RecalcStyleCount],
    ["Script duration", (r) => r.metrics.ScriptDuration],
    ["Task duration", (r) => r.metrics.TaskDuration],
    ["Resources", (r) => r.resourceStats.count],
    ["Encoded resource bytes", (r) => r.resourceStats.encoded],
  ];

  return rows.map(([metric, pick]) => {
    const baselineValue = reports.reduce(
      (sum, report) => sum + Number(pick(report.baseline) || 0),
      0,
    );
    const lightValue = reports.reduce(
      (sum, report) => sum + Number(pick(report.light) || 0),
      0,
    );
    return {
      metric,
      baseline: formatValue(baselineValue),
      light: formatValue(lightValue),
      change: formatChange(baselineValue, lightValue),
    };
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function closeBrowser(browser) {
  await Promise.race([
    browser.close(),
    delay(5000).then(() => {
      browser.process()?.kill();
    }),
  ]).catch(() => {
    browser.process()?.kill();
  });
}

function formatValue(value) {
  if (value === undefined || value === null || Number.isNaN(value))
    return "n/a";
  if (typeof value === "number" && Math.abs(value) >= 1024 * 1024)
    return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return String(value);
}

function formatChange(before, after) {
  if (
    before === undefined ||
    before === null ||
    after === undefined ||
    after === null ||
    before === 0
  )
    return "n/a";
  const delta = after - before;
  const pct = (delta / before) * 100;
  const sign = delta > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

async function findBrowser() {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ];

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Keep looking.
    }
  }

  return null;
}
