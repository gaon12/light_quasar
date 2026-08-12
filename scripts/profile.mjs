import { execFile } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import puppeteer from "puppeteer-core";

import {
  REPORT_SCHEMA_VERSION,
  buildRunSchedule,
  campaignExitCode,
  createArtifactFilename,
  createNetworkCollector,
  formatSummaryForConsole,
  isAllowedTargetUrl,
  isCriticalPendingRequest,
  parsePositiveInteger,
  parseTargetUrls,
  resolveArtifactPath,
  runCampaign,
  serializeError,
  summarizeObservedMetrics,
} from "./profile-core.mjs";

const executeFile = promisify(execFile);
const scriptPath = fileURLToPath(import.meta.url);
const scriptDirectory = path.dirname(scriptPath);
const rootDirectory = path.resolve(scriptDirectory, "..");
const extensionDirectory = path.join(rootDirectory, "extension");
const reportsDirectory = path.join(rootDirectory, "reports");
const viewport = { deviceScaleFactor: 1, height: 900, width: 1366 };
const validArguments = new Set(["--fast", "--headed"]);
const formalPairCount = 6;
const probeUrl =
  "https://quasarzone.com/bbs/__light_quasar_profile_preflight__";

export async function main({
  argv = process.argv.slice(2),
  env = process.env,
} = {}) {
  const options = await loadOptions({ argv, env });
  const git = await readGitMetadata();
  await fs.mkdir(reportsDirectory, { recursive: true });
  await fs.mkdir(options.runDirectory, { recursive: false });

  const payload = {
    metadata: {
      armCooldownMs: options.armCooldownMs,
      browserExecutable: options.browserPath,
      cacheDisabled: true,
      commit: git.commit,
      customConditions: options.customConditions,
      extension: {
        description: options.manifest.description,
        name: options.manifest.name,
        version: options.manifest.version,
      },
      networkIdleTimeoutMs: options.networkIdleTimeoutMs,
      headless: options.headless,
      nonStatistical:
        options.fast ||
        options.customConditions ||
        options.pairCount < formalPairCount,
      order: "alternating AB/BA with a fresh browser profile for every arm",
      pairCount: options.pairCount,
      puppeteerVersion: options.puppeteerVersion,
      schemaVersion: REPORT_SCHEMA_VERSION,
      settleMs: options.settleMs,
      serviceWorkerBypassed: true,
      startedAt: options.startedAt,
      targetUrls: options.urls,
      viewport,
      workingTreeDirty: git.dirty,
    },
    reports: [],
    status: "running",
  };

  try {
    payload.metadata.preflight = await verifyProfilerPreflight(options);
    await writeReport(options.reportPath, payload);
    const schedule = buildRunSchedule(options.pairCount);
    const expectedResultCount = schedule.length * options.urls.length;
    let resultCount = 0;
    const campaign = await runCampaign({
      async onResult({ reports }) {
        payload.reports = reports;
        await writeReport(options.reportPath, payload);
        resultCount += 1;
        if (resultCount < expectedResultCount && options.armCooldownMs > 0) {
          await delay(options.armCooldownMs);
        }
      },
      runOne: (step) => runProfile({ ...options, ...step }),
      schedule,
      urls: options.urls,
    });

    payload.completedAt = new Date().toISOString();
    payload.reports = campaign.reports;
    payload.status = campaign.failed ? "failed" : "complete";
    await writeReport(options.reportPath, payload);
    printCampaign(payload, options.reportPath);
    return campaignExitCode(campaign);
  } catch (error) {
    payload.completedAt = new Date().toISOString();
    payload.fatalError = serializeError(error);
    payload.status = "failed";
    await writeReport(options.reportPath, payload).catch(() => {});
    throw error;
  }
}

async function loadOptions({ argv, env }) {
  const unknownArguments = argv.filter(
    (argument) => !validArguments.has(argument),
  );
  if (unknownArguments.length > 0) {
    throw new Error(
      `Unknown profiler argument(s): ${unknownArguments.join(", ")}`,
    );
  }

  const fast = argv.includes("--fast");
  const pairCount = parsePositiveInteger(
    env.QZ_PROFILE_PAIRS || (fast ? 1 : formalPairCount),
    "QZ_PROFILE_PAIRS",
  );
  const settleMs = parseDuration(
    env.QZ_PROFILE_SETTLE_MS,
    fast ? 1_500 : 9_000,
    "QZ_PROFILE_SETTLE_MS",
  );
  const networkIdleTimeoutMs = parseDuration(
    env.QZ_PROFILE_NETWORK_IDLE_TIMEOUT_MS,
    fast ? 8_000 : 30_000,
    "QZ_PROFILE_NETWORK_IDLE_TIMEOUT_MS",
  );
  const armCooldownMs = parseNonNegativeDuration(
    env.QZ_PROFILE_ARM_COOLDOWN_MS,
    fast ? 5_000 : 10_000,
    "QZ_PROFILE_ARM_COOLDOWN_MS",
  );
  const browserPath = await findBrowser(env);
  if (!browserPath) {
    throw new Error(
      "Chrome or Edge was not found. Set PUPPETEER_EXECUTABLE_PATH to the browser executable.",
    );
  }

  const startedAt = new Date().toISOString();
  const runId = `profile-${Date.now()}`;
  const runDirectory = path.join(reportsDirectory, runId);
  return {
    armCooldownMs,
    browserPath,
    customConditions: [
      "QZ_PROFILE_PAIRS",
      "QZ_PROFILE_SETTLE_MS",
      "QZ_PROFILE_NETWORK_IDLE_TIMEOUT_MS",
      "QZ_PROFILE_ARM_COOLDOWN_MS",
    ].some((name) => env[name] !== undefined),
    fast,
    headless: !argv.includes("--headed"),
    manifest: JSON.parse(
      await fs.readFile(path.join(extensionDirectory, "manifest.json"), "utf8"),
    ),
    networkIdleTimeoutMs,
    pairCount,
    puppeteerVersion: await readPuppeteerVersion(),
    reportPath: path.join(runDirectory, "report.json"),
    runDirectory,
    runId,
    settleMs,
    startedAt,
    urls: parseTargetUrls(env.QZ_URLS || env.QZ_URL),
  };
}

async function runProfile(options) {
  const { label, url } = options;
  console.log(
    `Starting pair ${options.pairIndex + 1}, order ${options.orderIndex + 1}, ${label}: ${url}`,
  );

  const userDataDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), `light-quasar-${label}-`),
  );
  const warnings = [];
  let browser;
  let page;
  let client;

  try {
    browser = await launchBrowser(options, userDataDirectory);

    const extension = await installAndVerifyExtension(browser, options);

    page = await browser.newPage();
    page.setDefaultTimeout(15_000);
    page.setDefaultNavigationTimeout(60_000);
    await page.setCacheEnabled(false);
    await page.evaluateOnNewDocument(installPerformanceObservers);

    const consoleErrors = [];
    const pageErrors = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => pageErrors.push(error.message));

    client = await page.createCDPSession();
    const extensionContexts = [];
    const extensionContextById = new Map();
    const networkCollector = createNetworkCollector();
    client.on("Network.loadingFailed", networkCollector.loadingFailed);
    client.on("Network.loadingFinished", networkCollector.loadingFinished);
    client.on("Network.requestWillBeSent", networkCollector.requestWillBeSent);
    client.on("Network.responseReceived", networkCollector.responseReceived);
    client.on("Runtime.executionContextCreated", ({ context }) => {
      if (context.origin?.startsWith("chrome-extension://")) {
        extensionContextById.set(context.id, {
          frameId: context.auxData?.frameId || null,
          id: context.id,
          name: context.name,
          origin: context.origin,
        });
        extensionContexts.splice(
          0,
          extensionContexts.length,
          ...extensionContextById.values(),
        );
      }
    });
    client.on("Runtime.executionContextDestroyed", ({ executionContextId }) => {
      extensionContextById.delete(executionContextId);
      extensionContexts.splice(
        0,
        extensionContexts.length,
        ...extensionContextById.values(),
      );
    });
    client.on("Runtime.executionContextsCleared", () => {
      extensionContextById.clear();
      extensionContexts.length = 0;
    });
    await client.send("Network.enable");
    await client.send("Network.setBypassServiceWorker", { bypass: true });
    await client.send("Network.setCacheDisabled", { cacheDisabled: true });
    await client.send("Performance.enable");
    await client.send("Runtime.enable");

    const measuredAt = new Date().toISOString();
    const started = performance.now();
    const response = await page.goto(url, {
      timeout: 60_000,
      waitUntil: "domcontentloaded",
    });
    validateNavigationResponse(response, page.url());
    validateNavigationDestination(url, page.url());
    await page.waitForFunction(() => document.readyState === "complete", {
      timeout: 30_000,
    });
    await validateDocument(page);

    try {
      await page.waitForNetworkIdle({
        idleTime: 1_200,
        timeout: options.networkIdleTimeoutMs,
      });
    } catch (error) {
      warnings.push(`Network idle was not reached: ${error.message}`);
    }
    await delay(options.settleMs);
    await validateDocument(page);
    verifyTargetExtensionContext({
      extension,
      extensionContexts,
      manifest: options.manifest,
      withExtension: options.withExtension,
    });

    const [performanceMetrics, domStats, navTiming, rawObserved] =
      await Promise.all([
        client.send("Performance.getMetrics"),
        collectDomStats(page),
        collectNavigationTiming(page),
        page.evaluate(() => globalThis.__qzlTakeProfileSnapshot?.() || null),
      ]);
    if (!rawObserved)
      throw new Error("The performance observer snapshot is unavailable.");
    const observer = validateObservedSnapshot(rawObserved);
    if (observer.optionalErrors.length > 0) {
      warnings.push(
        `Optional PerformanceObserver registration failed: ${observer.optionalErrors
          .map((entry) => `${entry.type}: ${entry.message}`)
          .join(" | ")}`,
      );
    }

    const elapsedMs = Math.round(performance.now() - started);
    const resourceStats = networkCollector.summarize();
    const { frameTree } = await client.send("Page.getFrameTree");
    const criticalPending = resourceStats.pendingRequests.filter((request) =>
      isCriticalPendingRequest(request, frameTree.frame.id),
    );
    if (criticalPending.length > 0) {
      throw new ProfileRunError(
        `Network accounting is incomplete for ${criticalPending.length} critical request(s).`,
        { pendingRequests: criticalPending },
      );
    }
    if (resourceStats.pending > 0) {
      warnings.push(
        `${resourceStats.pending} non-critical request(s) were still pending at the snapshot.`,
      );
    }

    const filename = createArtifactFilename(options);
    const screenshotPath = resolveArtifactPath(options.runDirectory, filename);
    let screenshot = screenshotPath;
    try {
      await page.screenshot({
        captureBeyondViewport: false,
        fullPage: false,
        path: screenshotPath,
        timeout: 15_000,
      });
    } catch (error) {
      screenshot = null;
      warnings.push(`Screenshot failed: ${error.message}`);
    }

    console.log(
      `Finished pair ${options.pairIndex + 1}, order ${options.orderIndex + 1}, ${label}.`,
    );
    return {
      browserVersion: await browser.version(),
      consoleErrors,
      domStats,
      elapsedMs,
      extension,
      finalUrl: page.url(),
      measuredAt,
      metrics: normalizeMetrics(performanceMetrics.metrics),
      navTiming,
      observer,
      pageErrors,
      resourceStats,
      screenshot,
      warnings,
      webVitals: summarizeObservedMetrics(rawObserved),
    };
  } finally {
    await settleWithin(client?.detach(), 3_000);
    await settleWithin(page?.close(), 3_000);
    if (browser) await closeBrowser(browser);
    try {
      await removeOwnedProfileDirectory(userDataDirectory);
    } catch (error) {
      const warning = `Temporary browser profile cleanup failed (${userDataDirectory}): ${error.message}`;
      warnings.push(warning);
      console.warn(warning);
    }
  }
}

async function launchBrowser(options, userDataDirectory) {
  return puppeteer.launch({
    args: [
      "--disable-background-networking",
      "--disable-default-apps",
      "--disable-features=Translate,OptimizationHints",
      "--disable-sync",
      "--metrics-recording-only",
      "--no-default-browser-check",
      "--no-first-run",
      `--window-size=${viewport.width},${viewport.height}`,
    ],
    browser: "chrome",
    defaultViewport: viewport,
    enableExtensions: true,
    executablePath: options.browserPath,
    headless: options.headless,
    pipe: true,
    protocol: "cdp",
    timeout: 60_000,
    userDataDir: userDataDirectory,
  });
}

async function verifyProfilerPreflight(options) {
  const results = [];
  for (const withExtension of [false, true]) {
    const label = withExtension ? "light-quasar" : "baseline";
    console.log(`Running isolated ${label} preflight...`);
    const userDataDirectory = await fs.mkdtemp(
      path.join(os.tmpdir(), `light-quasar-preflight-${label}-`),
    );
    let browser;
    try {
      browser = await launchBrowser(options, userDataDirectory);
      const extension = await installAndVerifyExtension(browser, {
        ...options,
        withExtension,
      });
      await verifyExtensionPreflight(browser, withExtension);
      results.push({
        extensionId: extension?.id || null,
        label,
        verified: true,
      });
    } finally {
      if (browser) await closeBrowser(browser);
      await removeOwnedProfileDirectory(userDataDirectory);
    }
  }
  return {
    measuredBrowsersWarmed: false,
    results,
    verifiedAt: new Date().toISOString(),
  };
}

async function installAndVerifyExtension(browser, options) {
  if (!options.withExtension) return null;

  const expectedPath = await fs.realpath(extensionDirectory);
  const id = await browser.installExtension(expectedPath);
  const installed = (await browser.extensions()).get(id);
  if (!installed?.enabled)
    throw new Error("The installed extension is not enabled.");
  if (installed.name !== options.manifest.name) {
    throw new Error(`Unexpected installed extension name: ${installed.name}`);
  }
  if (installed.version !== options.manifest.version) {
    throw new Error(
      `Unexpected installed extension version: ${installed.version}`,
    );
  }
  const installedPath = await fs.realpath(installed.path);
  if (normalizePath(installedPath) !== normalizePath(expectedPath)) {
    throw new Error(`Unexpected installed extension path: ${installed.path}`);
  }

  return {
    enabled: true,
    id,
    name: installed.name,
    path: installedPath,
    version: installed.version,
  };
}

async function verifyExtensionPreflight(browser, withExtension) {
  const page = await browser.newPage();
  const preflightErrors = [];
  try {
    page.on("console", (message) => {
      if (message.type() === "error") preflightErrors.push(message.text());
    });
    page.on("pageerror", (error) => preflightErrors.push(error.message));
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      void handlePreflightRequest(request).catch((error) => {
        preflightErrors.push(error.message);
      });
    });
    await page.goto(probeUrl, { timeout: 15_000, waitUntil: "load" });

    if (withExtension) {
      await page.waitForFunction(
        () => {
          const slide = document.querySelector("#qzl-profile-hidden");
          return (
            slide?.classList.contains("qzl-native-slick-guard") &&
            slide.style.getPropertyValue("--qzl-intrinsic-inline-size") ===
              "320px" &&
            slide.style.getPropertyValue("--qzl-intrinsic-block-size") ===
              "120px" &&
            getComputedStyle(slide).contentVisibility === "auto"
          );
        },
        { timeout: 5_000 },
      );
    } else {
      await delay(300);
      const changed = await page.$eval("#qzl-profile-hidden", (slide) => ({
        blockSize: slide.style.getPropertyValue("--qzl-intrinsic-block-size"),
        guarded: slide.classList.contains("qzl-native-slick-guard"),
        inlineSize: slide.style.getPropertyValue("--qzl-intrinsic-inline-size"),
      }));
      if (changed.guarded || changed.inlineSize || changed.blockSize) {
        throw new Error("The baseline preflight was unexpectedly modified.");
      }
    }
    if (preflightErrors.length > 0) {
      throw new Error(
        `Extension preflight error: ${preflightErrors.join(" | ")}`,
      );
    }
  } finally {
    await page.close().catch(() => {});
  }
}

async function handlePreflightRequest(request) {
  if (request.isNavigationRequest() && request.url() === probeUrl) {
    await request.respond({
      body: preflightHtml,
      contentType: "text/html; charset=utf-8",
      status: 200,
    });
  } else {
    await request.respond({ status: 204 });
  }
}

function installPerformanceObservers() {
  if (window !== window.top) return;

  const state = {
    fcpMs: null,
    interactionDurations: new Map(),
    layoutShifts: [],
    lcpElement: null,
    lcpMs: null,
    longTaskDurations: [],
    observerErrors: [],
    registeredEntryTypes: [],
    supportedEntryTypes: [...(PerformanceObserver.supportedEntryTypes || [])],
  };
  const registrations = [];
  const supported = new Set(state.supportedEntryTypes);

  function register(type, options, consume) {
    if (!supported.has(type)) return;
    try {
      const observer = new PerformanceObserver((list) =>
        consume(list.getEntries()),
      );
      observer.observe(options);
      registrations.push({ consume, observer });
      state.registeredEntryTypes.push(type);
    } catch (error) {
      state.observerErrors.push({ message: error.message, type });
    }
  }

  function consumePaint(entries) {
    for (const entry of entries) {
      if (entry.name === "first-contentful-paint")
        state.fcpMs = entry.startTime;
    }
  }

  function consumeLcp(entries) {
    for (const entry of entries) {
      state.lcpMs = entry.renderTime || entry.loadTime || entry.startTime;
      const element = entry.element;
      let resourceUrl = null;
      if (entry.url) {
        try {
          const parsed = new URL(entry.url, location.href);
          resourceUrl = `${parsed.origin}${parsed.pathname}`;
        } catch {
          resourceUrl = null;
        }
      }
      state.lcpElement = element
        ? {
            className: String(element.className || "").slice(0, 160),
            id: String(element.id || "").slice(0, 80),
            tagName: element.tagName,
            url: resourceUrl,
          }
        : null;
    }
  }

  function consumeLayoutShifts(entries) {
    for (const entry of entries) {
      state.layoutShifts.push({
        hadRecentInput: entry.hadRecentInput,
        startTime: entry.startTime,
        value: entry.value,
      });
    }
  }

  function consumeLongTasks(entries) {
    for (const entry of entries) state.longTaskDurations.push(entry.duration);
  }

  function consumeEvents(entries) {
    for (const entry of entries) {
      if (!entry.interactionId) continue;
      const current = state.interactionDurations.get(entry.interactionId) || 0;
      state.interactionDurations.set(
        entry.interactionId,
        Math.max(current, entry.duration),
      );
    }
  }

  register("paint", { buffered: true, type: "paint" }, consumePaint);
  register(
    "largest-contentful-paint",
    { buffered: true, type: "largest-contentful-paint" },
    consumeLcp,
  );
  register(
    "layout-shift",
    { buffered: true, type: "layout-shift" },
    consumeLayoutShifts,
  );
  register("longtask", { buffered: true, type: "longtask" }, consumeLongTasks);
  register(
    "event",
    { buffered: true, durationThreshold: 16, type: "event" },
    consumeEvents,
  );

  Object.defineProperty(globalThis, "__qzlTakeProfileSnapshot", {
    configurable: true,
    value() {
      for (const registration of registrations) {
        registration.consume(registration.observer.takeRecords());
      }
      return {
        fcpMs: state.fcpMs,
        interactionDurations: [...state.interactionDurations.values()],
        layoutShifts: [...state.layoutShifts],
        lcpElement: state.lcpElement,
        lcpMs: state.lcpMs,
        longTaskDurations: [...state.longTaskDurations],
        observerErrors: [...state.observerErrors],
        registeredEntryTypes: [...state.registeredEntryTypes],
        supportedEntryTypes: [...state.supportedEntryTypes],
      };
    },
  });
}

function validateNavigationResponse(response, currentUrl) {
  if (!response)
    throw new Error("Navigation did not return a main-document response.");
  if (!response.ok()) {
    throw new Error(
      `Navigation returned HTTP ${response.status()}: ${response.url()}`,
    );
  }
  if (!isAllowedTargetUrl(response.url()) || !isAllowedTargetUrl(currentUrl)) {
    throw new Error(
      `Navigation left the allowed Quasarzone hosts: ${currentUrl}`,
    );
  }
  if (stripHash(response.url()) !== stripHash(currentUrl)) {
    throw new Error(
      `The response URL and page URL differ: ${response.url()} versus ${currentUrl}`,
    );
  }
  const contentType = response.headers()["content-type"] || "";
  if (!/^text\/html(?:;|$)/i.test(contentType)) {
    throw new Error(
      `Expected an HTML document, received: ${contentType || "unknown"}`,
    );
  }
}

function validateNavigationDestination(requestedValue, finalValue) {
  const requested = new URL(requestedValue);
  const final = new URL(finalValue);
  if (
    requested.pathname !== final.pathname ||
    requested.search !== final.search
  ) {
    throw new Error(
      `Navigation changed the requested path or query: ${requested.pathname}${requested.search} -> ${final.pathname}${final.search}`,
    );
  }
}

async function validateDocument(page) {
  const state = await page.evaluate(() => ({
    bodyChildren: document.body?.childElementCount || 0,
    contentType: document.contentType,
    hasChallenge: Boolean(
      document.querySelector(
        "#challenge-running, .cf-challenge, [data-testid='challenge-stage']",
      ),
    ),
    readyState: document.readyState,
    title: document.title,
  }));
  if (state.contentType !== "text/html") {
    throw new Error(`Unexpected document content type: ${state.contentType}`);
  }
  if (state.readyState !== "complete" || state.bodyChildren === 0) {
    throw new Error(
      "The target document did not finish rendering a usable body.",
    );
  }
  if (
    state.hasChallenge ||
    /just a moment|attention required/i.test(state.title)
  ) {
    throw new Error(
      "A challenge or interstitial page replaced the target document.",
    );
  }
}

function verifyTargetExtensionContext({
  extension,
  extensionContexts,
  manifest,
  withExtension,
}) {
  const matchingContexts = extensionContexts.filter(
    (context) =>
      context.name === manifest.name &&
      context.origin === `chrome-extension://${extension?.id || "missing"}`,
  );
  if (withExtension && matchingContexts.length === 0) {
    throw new Error(
      "The extension content-script world was not created on the target page.",
    );
  }
  if (
    !withExtension &&
    extensionContexts.some((context) => context.name === manifest.name)
  ) {
    throw new Error(
      "The Light Quasar content script unexpectedly ran in the baseline arm.",
    );
  }
}

function validateObservedSnapshot(snapshot) {
  const requiredEntryTypes = [
    "paint",
    "largest-contentful-paint",
    "layout-shift",
    "longtask",
  ];
  const registered = new Set(snapshot.registeredEntryTypes || []);
  const missing = requiredEntryTypes.filter((type) => !registered.has(type));
  const observerErrors = snapshot.observerErrors || [];
  const requiredErrors = observerErrors.filter((entry) =>
    requiredEntryTypes.includes(entry.type),
  );
  if (missing.length > 0 || requiredErrors.length > 0) {
    throw new ProfileRunError(
      "Required PerformanceObserver registration failed.",
      {
        missingEntryTypes: missing,
        observerErrors: requiredErrors,
      },
    );
  }
  return {
    optionalErrors: observerErrors.filter(
      (entry) => !requiredEntryTypes.includes(entry.type),
    ),
    registeredEntryTypes: [...registered],
    supportedEntryTypes: [...(snapshot.supportedEntryTypes || [])],
  };
}

async function collectDomStats(page) {
  return page.evaluate(() => ({
    buttons: document.querySelectorAll("button").length,
    forms: document.forms.length,
    guardedSlides: document.querySelectorAll(".qzl-native-slick-guard").length,
    iframes: document.querySelectorAll("iframe").length,
    images: document.images.length,
    nodes: document.querySelectorAll("*").length,
    scripts: document.scripts.length,
    stylesheets: document.styleSheets.length,
  }));
}

async function collectNavigationTiming(page) {
  return page.evaluate(() => {
    const entry = performance.getEntriesByType("navigation")[0];
    if (!entry) return null;
    return {
      decodedBodySize: entry.decodedBodySize,
      domContentLoadedMs: entry.domContentLoadedEventEnd,
      encodedBodySize: entry.encodedBodySize,
      loadMs: entry.loadEventEnd,
      responseEndMs: entry.responseEnd,
      transferSize: entry.transferSize,
    };
  });
}

function normalizeMetrics(metrics) {
  return Object.fromEntries(
    metrics.map(({ name, value }) => [name, Math.round(value * 1_000) / 1_000]),
  );
}

async function closeBrowser(browser) {
  const browserProcess = browser.process();
  browserProcess?.once("error", () => {});
  let timeoutHandle;
  const timeout = new Promise((_, reject) => {
    timeoutHandle = setTimeout(
      () => reject(new Error("Browser close timed out.")),
      5_000,
    );
    timeoutHandle.unref?.();
  });

  try {
    await Promise.race([browser.close(), timeout]);
  } catch {
    try {
      browserProcess?.kill();
    } catch {
      // Cleanup must not replace the profile result with a process-kill error.
    }
  } finally {
    clearTimeout(timeoutHandle);
  }

  if (browserProcess && browserProcess.exitCode === null) {
    await Promise.race([once(browserProcess, "exit"), delay(5_000)]).catch(
      () => {},
    );
  }
  await delay(250);
}

export async function removeOwnedProfileDirectory(directory) {
  const resolvedDirectory = path.resolve(directory);
  const resolvedTemporaryRoot = await fs.realpath(os.tmpdir());
  const expectedPrefix = `${normalizePath(resolvedTemporaryRoot)}${path.sep}`;
  if (
    !normalizePath(resolvedDirectory).startsWith(expectedPrefix) ||
    !path.basename(resolvedDirectory).startsWith("light-quasar-")
  ) {
    throw new Error(
      `Refusing to remove an unowned browser profile: ${directory}`,
    );
  }
  await fs.rm(resolvedDirectory, {
    force: true,
    maxRetries: 12,
    recursive: true,
    retryDelay: 250,
  });
}

async function writeReport(reportPath, payload) {
  const temporaryPath = `${reportPath}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    flush: true,
  });
  await fs.rename(temporaryPath, reportPath);
}

function printCampaign(payload, reportPath) {
  console.log(`Report: ${reportPath}`);
  if (payload.metadata.nonStatistical) {
    console.warn(
      "This run is non-statistical and must not be used as a performance claim.",
    );
  }
  for (const report of payload.reports) {
    console.log(`\nURL: ${report.url}`);
    console.table(formatSummaryForConsole(report.summary || []));
    if (report.errors.length > 0) {
      console.log("Failed arms:");
      console.table(
        report.errors.map((entry) => ({
          error: entry.error.message,
          label: entry.label,
          order: entry.orderIndex + 1,
          pair: entry.pairIndex + 1,
        })),
      );
    }
  }
}

async function readPuppeteerVersion() {
  try {
    const packageJson = JSON.parse(
      await fs.readFile(
        path.join(
          rootDirectory,
          "node_modules",
          "puppeteer-core",
          "package.json",
        ),
        "utf8",
      ),
    );
    return packageJson.version;
  } catch {
    return null;
  }
}

async function readGitMetadata() {
  try {
    const [{ stdout: commitOutput }, { stdout: statusOutput }] =
      await Promise.all([
        executeFile("git", ["rev-parse", "HEAD"], {
          cwd: rootDirectory,
          windowsHide: true,
        }),
        executeFile("git", ["status", "--porcelain"], {
          cwd: rootDirectory,
          windowsHide: true,
        }),
      ]);
    return {
      commit: commitOutput.trim() || null,
      dirty: statusOutput.trim().length > 0,
    };
  } catch {
    return { commit: null, dirty: null };
  }
}

async function findBrowser(env) {
  const configured = env.PUPPETEER_EXECUTABLE_PATH?.trim();
  if (configured) {
    const resolved = path.resolve(configured);
    await fs.access(resolved);
    return fs.realpath(resolved);
  }

  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    env.LOCALAPPDATA
      ? path.join(
          env.LOCALAPPDATA,
          "Google",
          "Chrome",
          "Application",
          "chrome.exe",
        )
      : null,
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return await fs.realpath(candidate);
    } catch {
      // Keep looking through supported installation locations.
    }
  }
  return null;
}

function parseDuration(value, fallback, name) {
  if (value === undefined || value === "") return fallback;
  return parsePositiveInteger(value, name, { maximum: 120_000 });
}

function parseNonNegativeDuration(value, fallback, name) {
  if (value === undefined || value === "") return fallback;
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
    throw new Error(`${name} must be a non-negative integer.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > 120_000) {
    throw new Error(`${name} must be an integer between 0 and 120000.`);
  }
  return parsed;
}

function stripHash(value) {
  const url = new URL(value);
  url.hash = "";
  return url.href;
}

function normalizePath(value) {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function settleWithin(promise, milliseconds) {
  if (!promise) return;
  let timeoutHandle;
  const timeout = new Promise((resolve) => {
    timeoutHandle = setTimeout(resolve, milliseconds);
    timeoutHandle.unref?.();
  });
  try {
    await Promise.race([promise.catch(() => {}), timeout]);
  } finally {
    clearTimeout(timeoutHandle);
  }
}

class ProfileRunError extends Error {
  constructor(message, details) {
    super(message);
    this.name = "ProfileRunError";
    this.details = details;
  }
}

const preflightHtml = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Light Quasar profiler preflight</title></head>
  <body>
    <main class="content-board-area">
      <section class="column-content-item-area slick-initialized">
        <article class="slick-slide slick-active" aria-hidden="false" style="display:block;width:320px;height:120px">active</article>
        <article id="qzl-profile-hidden" class="slick-slide" aria-hidden="true" style="display:block;width:320px;height:120px">hidden</article>
      </section>
    </main>
  </body>
</html>`;

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(
      error instanceof Error ? error.stack || error.message : String(error),
    );
    process.exitCode = 1;
  }
}
