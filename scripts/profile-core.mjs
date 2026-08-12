import { createHash } from "node:crypto";
import path from "node:path";

export const DEFAULT_TARGET_URL = "https://quasarzone.com/";
export const REPORT_SCHEMA_VERSION = 2;

const allowedHosts = new Set(["quasarzone.com", "www.quasarzone.com"]);
const allowedLabels = new Set(["baseline", "light-quasar"]);
const maximumPairCount = 100;

const metricDefinitions = [
  { metric: "DOM nodes", pick: (run) => run.domStats.nodes, unit: "count" },
  {
    metric: "Guarded slides",
    pick: (run) => run.domStats.guardedSlides,
    unit: "count",
  },
  {
    metric: "JS heap used",
    pick: (run) => run.metrics.JSHeapUsedSize,
    unit: "bytes",
  },
  {
    metric: "Layout count",
    pick: (run) => run.metrics.LayoutCount,
    unit: "count",
  },
  {
    metric: "Recalc style count",
    pick: (run) => run.metrics.RecalcStyleCount,
    unit: "count",
  },
  {
    metric: "Script duration",
    pick: (run) => run.metrics.ScriptDuration,
    unit: "seconds",
  },
  {
    metric: "Task duration",
    pick: (run) => run.metrics.TaskDuration,
    unit: "seconds",
  },
  {
    metric: "FCP",
    pick: (run) => run.webVitals.fcpMs,
    unit: "milliseconds",
  },
  {
    metric: "LCP",
    pick: (run) => run.webVitals.lcpMs,
    unit: "milliseconds",
  },
  { metric: "CLS", pick: (run) => run.webVitals.cls, unit: "score" },
  {
    metric: "Observed INP candidate",
    pick: (run) => run.webVitals.observedInpCandidateMs,
    unit: "milliseconds",
  },
  {
    metric: "Long tasks",
    pick: (run) => run.webVitals.longTasks.count,
    unit: "count",
  },
  {
    metric: "Long-task total",
    pick: (run) => run.webVitals.longTasks.totalMs,
    unit: "milliseconds",
  },
  {
    metric: "Long-task blocking portion",
    pick: (run) => run.webVitals.longTasks.blockingMs,
    unit: "milliseconds",
  },
  {
    metric: "Resources",
    pick: (run) => run.resourceStats.count,
    unit: "count",
  },
  {
    metric: "Encoded resource bytes",
    pick: (run) =>
      run.resourceStats.pending === 0 && run.resourceStats.failed === 0
        ? run.resourceStats.encoded
        : null,
    unit: "bytes",
  },
];

export function parseTargetUrls(rawValue = DEFAULT_TARGET_URL) {
  const values = String(rawValue)
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  if (values.length === 0)
    throw new Error("At least one target URL is required.");

  const urls = values.map((value) => {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`Invalid target URL: ${value}`);
    }

    if (url.protocol !== "https:") {
      throw new Error(`Only HTTPS targets are allowed: ${value}`);
    }
    if (!allowedHosts.has(url.hostname.toLowerCase())) {
      throw new Error(`Target host is not allowed: ${url.hostname}`);
    }
    if (url.username || url.password) {
      throw new Error(`Credentials are not allowed in target URLs: ${value}`);
    }

    url.hash = "";
    return url.href;
  });

  return [...new Set(urls)];
}

export function isAllowedTargetUrl(value) {
  try {
    parseTargetUrls(value);
    return true;
  } catch {
    return false;
  }
}

export function parsePositiveInteger(
  value,
  name,
  { maximum = maximumPairCount } = {},
) {
  if (typeof value === "boolean") {
    throw new Error(`${name} must be a positive integer.`);
  }
  if (typeof value === "string" && !/^\d+$/.test(value.trim())) {
    throw new Error(`${name} must be a positive integer.`);
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${name} must be an integer between 1 and ${maximum}.`);
  }
  return parsed;
}

export function buildRunSchedule(pairCount) {
  const count = parsePositiveInteger(pairCount, "pair count");
  const schedule = [];

  for (let pairIndex = 0; pairIndex < count; pairIndex += 1) {
    const labels =
      pairIndex % 2 === 0
        ? ["baseline", "light-quasar"]
        : ["light-quasar", "baseline"];

    labels.forEach((label, orderIndex) => {
      schedule.push({
        label,
        orderIndex,
        pairIndex,
        withExtension: label === "light-quasar",
      });
    });
  }

  return schedule;
}

export function createArtifactFilename({
  label,
  orderIndex,
  pairIndex,
  url,
  urlIndex,
}) {
  if (!allowedLabels.has(label))
    throw new Error(`Unknown profile label: ${label}`);
  for (const [name, value] of Object.entries({
    orderIndex,
    pairIndex,
    urlIndex,
  })) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`${name} must be a non-negative integer.`);
    }
  }

  const urlNumber = String(urlIndex + 1).padStart(2, "0");
  const pairNumber = String(pairIndex + 1).padStart(2, "0");
  const orderNumber = String(orderIndex + 1);
  const urlHash = createHash("sha256").update(url).digest("hex").slice(0, 8);
  return `${urlNumber}-${slugifyTarget(url)}-${urlHash}-pair-${pairNumber}-order-${orderNumber}-${label}.png`;
}

export function slugifyTarget(value) {
  const url = new URL(value);
  const path =
    url.pathname === "/" ? "home" : url.pathname.replace(/^\/+|\/+$/g, "");
  const query =
    url.searchParams.size > 0 ? `-${url.searchParams.toString()}` : "";
  const slug = `${path}${query}`
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return (slug || "page").slice(0, 64);
}

export function resolveArtifactPath(runDirectory, filename) {
  const resolvedDirectory = path.resolve(runDirectory);
  const resolvedFile = path.resolve(runDirectory, filename);
  const prefix = `${resolvedDirectory.toLowerCase()}${path.sep}`;
  if (!resolvedFile.toLowerCase().startsWith(prefix)) {
    throw new Error("Artifact path escaped the run directory.");
  }
  return resolvedFile;
}

export function createNetworkCollector() {
  const active = new Map();
  const redirectHops = [];

  function requestWillBeSent(event) {
    if (event.redirectResponse) {
      const previous = active.get(event.requestId) || {
        documentUrl: event.documentURL || "",
        frameId: event.frameId || null,
        hopIndex: 0,
        method: event.request?.method || "GET",
        requestId: event.requestId,
        type: String(event.type || "other").toLowerCase(),
        url: event.redirectResponse.url || "",
      };
      redirectHops.push({
        ...previous,
        encoded: finiteNumber(event.redirectResponse.encodedDataLength, 0),
        failed: false,
        finished: true,
        fromDiskCache: Boolean(event.redirectResponse.fromDiskCache),
        fromServiceWorker: Boolean(event.redirectResponse.fromServiceWorker),
        protocol: event.redirectResponse.protocol || null,
        redirect: true,
        status: finiteNumber(event.redirectResponse.status, 0),
        url: event.redirectResponse.url || previous.url || "",
      });
      active.set(event.requestId, {
        documentUrl: event.documentURL || "",
        failed: false,
        finished: false,
        frameId: event.frameId || null,
        hopIndex: previous.hopIndex + 1,
        method: event.request?.method || "GET",
        requestId: event.requestId,
        type: String(event.type || previous.type || "other").toLowerCase(),
        url: event.request?.url || "",
      });
      return;
    }

    const current = active.get(event.requestId) || {};
    active.set(event.requestId, {
      ...current,
      documentUrl: event.documentURL || current.documentUrl || "",
      failed: false,
      finished: false,
      frameId: event.frameId || current.frameId || null,
      hopIndex: current.hopIndex || 0,
      method: event.request?.method || current.method || "GET",
      requestId: event.requestId,
      type: String(event.type || current.type || "other").toLowerCase(),
      url: event.request?.url || current.url || "",
    });
  }

  function responseReceived(event) {
    const current = active.get(event.requestId) || {
      failed: false,
      finished: false,
      hopIndex: 0,
      requestId: event.requestId,
    };
    active.set(event.requestId, {
      ...current,
      fromDiskCache: Boolean(event.response?.fromDiskCache),
      fromServiceWorker: Boolean(event.response?.fromServiceWorker),
      protocol: event.response?.protocol || null,
      status: finiteNumber(event.response?.status, 0),
      type: String(event.type || current.type || "other").toLowerCase(),
      url: event.response?.url || current.url || "",
    });
  }

  function loadingFinished(event) {
    const current = active.get(event.requestId) || {
      failed: false,
      hopIndex: 0,
      requestId: event.requestId,
      type: "other",
      url: "",
    };
    if (current.finished) return;
    active.set(event.requestId, {
      ...current,
      encoded: finiteNumber(event.encodedDataLength, 0),
      finished: true,
    });
  }

  function loadingFailed(event) {
    const current = active.get(event.requestId) || {
      hopIndex: 0,
      requestId: event.requestId,
      url: "",
    };
    if (current.finished) return;
    active.set(event.requestId, {
      ...current,
      blockedReason: event.blockedReason || null,
      canceled: Boolean(event.canceled),
      errorText: event.errorText || "Unknown network failure",
      failed: true,
      finished: true,
      type: String(event.type || current.type || "other").toLowerCase(),
    });
  }

  function summarize() {
    const requests = [...redirectHops, ...active.values()]
      .filter((record) => record.url)
      .map(normalizeNetworkRecord);
    const byStatus = {};
    const byType = {};
    const failures = [];
    const pending = [];
    let encoded = 0;

    for (const record of requests) {
      const type = record.type || "other";
      encoded += record.encoded;
      byType[type] ||= { count: 0, encoded: 0, failed: 0, pending: 0 };
      byType[type].count += 1;
      byType[type].encoded += record.encoded;
      if (record.status > 0)
        byStatus[record.status] = (byStatus[record.status] || 0) + 1;

      if (!record.finished) {
        byType[type].pending += 1;
        pending.push(networkDiagnostic(record));
      }
      if (record.failed) {
        byType[type].failed += 1;
        failures.push(networkDiagnostic(record));
      }
    }

    return {
      byStatus,
      byType,
      count: requests.length,
      encoded,
      failed: failures.length,
      failures,
      pending: pending.length,
      pendingRequests: pending,
      requests,
    };
  }

  return {
    loadingFailed,
    loadingFinished,
    requestWillBeSent,
    responseReceived,
    summarize,
  };
}

export function isCriticalPendingRequest(request, mainFrameId) {
  if (!request || !mainFrameId) return false;
  if (
    ["font", "image", "media", "script", "stylesheet"].includes(request.type)
  ) {
    return true;
  }
  return request.type === "document" && request.frameId === mainFrameId;
}

export function summarizeObservedMetrics(raw = {}) {
  const durations = numericArray(raw.longTaskDurations, { nonNegative: true });
  const interactions = numericArray(raw.interactionDurations, {
    nonNegative: true,
  });
  const sortedInteractions = [...interactions].sort(
    (left, right) => right - left,
  );
  const interactionRank = Math.min(
    Math.floor(sortedInteractions.length / 50),
    Math.max(sortedInteractions.length - 1, 0),
  );

  return {
    cls:
      Array.isArray(raw.supportedEntryTypes) &&
      !raw.supportedEntryTypes.includes("layout-shift")
        ? null
        : calculateCls(raw.layoutShifts, raw.cls),
    fcpMs: finiteOrNull(raw.fcpMs),
    lcpElement: raw.lcpElement || null,
    lcpMs: finiteOrNull(raw.lcpMs),
    longTasks: {
      blockingMs: round(
        durations.reduce(
          (sum, duration) => sum + Math.max(duration - 50, 0),
          0,
        ),
      ),
      count: durations.length,
      maxMs: durations.length > 0 ? Math.max(...durations) : 0,
      totalMs: round(durations.reduce((sum, duration) => sum + duration, 0)),
    },
    observedInpCandidateMs:
      sortedInteractions.length > 0
        ? sortedInteractions[interactionRank]
        : null,
    observedInteractionCount: sortedInteractions.length,
  };
}

export function percentile(values, fraction) {
  if (!Array.isArray(values)) throw new TypeError("values must be an array.");
  if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) {
    throw new RangeError("fraction must be between 0 and 1.");
  }

  const sorted = numericArray(values).sort((left, right) => left - right);
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];

  const position = (sorted.length - 1) * fraction;
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  const weight = position - lowerIndex;
  return round(sorted[lowerIndex] * (1 - weight) + sorted[upperIndex] * weight);
}

export function summarizeSamples(values) {
  const samples = numericArray(values);
  if (samples.length === 0) {
    return {
      count: 0,
      iqr: null,
      max: null,
      median: null,
      min: null,
      q1: null,
      q3: null,
    };
  }

  const q1 = percentile(samples, 0.25);
  const q3 = percentile(samples, 0.75);
  return {
    count: samples.length,
    iqr: round(q3 - q1),
    max: Math.max(...samples),
    median: percentile(samples, 0.5),
    min: Math.min(...samples),
    q1,
    q3,
  };
}

export function buildStatisticalSummary(runs, expectedPairCount = null) {
  const pairIndexes = [...new Set(runs.map((run) => run.pairIndex))];
  const completePairs = pairIndexes
    .map((pairIndex) => ({
      baseline: runs.find(
        (run) => run.pairIndex === pairIndex && run.label === "baseline",
      ),
      light: runs.find(
        (run) => run.pairIndex === pairIndex && run.label === "light-quasar",
      ),
      pairIndex,
    }))
    .filter((pair) => pair.baseline && pair.light);
  const expected = expectedPairCount ?? pairIndexes.length;

  return metricDefinitions.map(({ metric, pick, unit }) => {
    const pairedAbsoluteChanges = [];
    const pairedPercentChanges = [];
    const metricPairs = completePairs
      .map((pair) => ({
        after: finiteOrNull(pick(pair.light)),
        before: finiteOrNull(pick(pair.baseline)),
      }))
      .filter((pair) => pair.before !== null && pair.after !== null);

    for (const { after, before } of metricPairs) {
      pairedAbsoluteChanges.push(after - before);
      if (before !== 0)
        pairedPercentChanges.push(((after - before) / before) * 100);
    }

    return {
      baseline: summarizeSamples(metricPairs.map((pair) => pair.before)),
      completePairCount: metricPairs.length,
      expectedPairCount: expected,
      light: summarizeSamples(metricPairs.map((pair) => pair.after)),
      metric,
      pairedAbsoluteChange: summarizeSamples(pairedAbsoluteChanges),
      pairedPercentChange: summarizeSamples(pairedPercentChanges),
      unit,
    };
  });
}

export async function runCampaign({ onResult, runOne, schedule, urls }) {
  validateCampaignInputs({ runOne, schedule, urls });
  const expectedPairCount = new Set(schedule.map((step) => step.pairIndex))
    .size;
  const reports = urls.map((url) => ({ errors: [], runs: [], url }));

  for (let urlIndex = 0; urlIndex < urls.length; urlIndex += 1) {
    const report = reports[urlIndex];

    for (const step of schedule) {
      let run;
      try {
        run = await runOne({ ...step, url: report.url, urlIndex });
        validateProfileRun(run);
      } catch (error) {
        const failedRun = {
          error: serializeError(error),
          label: step.label,
          orderIndex: step.orderIndex,
          pairIndex: step.pairIndex,
        };
        report.errors.push(failedRun);
        await onResult?.({ error: failedRun, report, reports, step, urlIndex });
        continue;
      }

      const successfulRun = { ...run, ...step };
      report.runs.push(successfulRun);
      await onResult?.({ report, reports, run: successfulRun, step, urlIndex });
    }

    report.summary = buildStatisticalSummary(report.runs, expectedPairCount);
  }

  return {
    failed: reports.some((report) => report.errors.length > 0),
    reports,
  };
}

export function campaignExitCode(campaign) {
  return campaign?.failed === false ? 0 : 1;
}

export function serializeError(error) {
  if (error instanceof Error) {
    return {
      message: error.message,
      name: error.name,
      stack: error.stack || null,
      ...(error.details === undefined ? {} : { details: error.details }),
    };
  }
  return { message: String(error), name: "Error", stack: null };
}

export function formatSummaryForConsole(summary) {
  return summary.map((row) => ({
    baseline: formatStats(row.baseline, row.unit),
    "complete pairs": `${row.completePairCount}/${row.expectedPairCount}`,
    "paired absolute": formatStats(row.pairedAbsoluteChange, row.unit),
    "paired percent": formatPercentStats(row.pairedPercentChange),
    light: formatStats(row.light, row.unit),
    metric: row.metric,
  }));
}

function calculateCls(layoutShifts, fallback) {
  if (!Array.isArray(layoutShifts)) return finiteOrNull(fallback);
  const shifts = layoutShifts
    .filter((entry) => !entry?.hadRecentInput)
    .map((entry) => ({
      startTime: finiteNumber(entry.startTime, NaN),
      value: finiteNumber(entry.value, NaN),
    }))
    .filter((entry) => Number.isFinite(entry.startTime) && entry.startTime >= 0)
    .filter((entry) => Number.isFinite(entry.value) && entry.value >= 0)
    .sort((left, right) => left.startTime - right.startTime);
  if (shifts.length === 0) return 0;

  let maximum = 0;
  let sessionStart = shifts[0].startTime;
  let previousTime = shifts[0].startTime;
  let sessionValue = 0;
  for (const shift of shifts) {
    if (
      shift.startTime - previousTime >= 1000 ||
      shift.startTime - sessionStart >= 5000
    ) {
      maximum = Math.max(maximum, sessionValue);
      sessionStart = shift.startTime;
      sessionValue = 0;
    }
    sessionValue += shift.value;
    previousTime = shift.startTime;
  }
  return round(Math.max(maximum, sessionValue));
}

function normalizeNetworkRecord(record) {
  return {
    blockedReason: record.blockedReason || null,
    canceled: Boolean(record.canceled),
    documentUrl: record.documentUrl || "",
    encoded: finiteNumber(record.encoded, 0),
    errorText: record.errorText || null,
    failed: Boolean(record.failed),
    finished: Boolean(record.finished),
    frameId: record.frameId || null,
    fromDiskCache: Boolean(record.fromDiskCache),
    fromServiceWorker: Boolean(record.fromServiceWorker),
    hopIndex: finiteNumber(record.hopIndex, 0),
    method: record.method || "GET",
    protocol: record.protocol || null,
    redirect: Boolean(record.redirect),
    requestId: record.requestId,
    status: finiteNumber(record.status, 0),
    type: String(record.type || "other").toLowerCase(),
    url: record.url || "",
  };
}

function networkDiagnostic(record) {
  return {
    blockedReason: record.blockedReason,
    canceled: record.canceled,
    errorText: record.errorText,
    frameId: record.frameId,
    method: record.method,
    requestId: record.requestId,
    status: record.status,
    type: record.type,
    url: record.url,
  };
}

function validateCampaignInputs({ runOne, schedule, urls }) {
  if (typeof runOne !== "function")
    throw new TypeError("runOne must be a function.");
  if (!Array.isArray(urls) || urls.length === 0) {
    throw new Error("At least one campaign URL is required.");
  }
  if (!Array.isArray(schedule) || schedule.length === 0) {
    throw new Error("A non-empty run schedule is required.");
  }

  const keys = new Set();
  for (const step of schedule) {
    if (!allowedLabels.has(step?.label))
      throw new Error("Schedule contains an unknown label.");
    if (!Number.isSafeInteger(step.pairIndex) || step.pairIndex < 0) {
      throw new Error("Schedule contains an invalid pair index.");
    }
    const key = `${step.pairIndex}:${step.label}`;
    if (keys.has(key))
      throw new Error(`Schedule contains a duplicate arm: ${key}`);
    keys.add(key);
  }
}

function validateProfileRun(run) {
  if (!run || typeof run !== "object" || Array.isArray(run)) {
    throw new TypeError("Profile run returned an invalid result.");
  }
  const requiredValues = [
    run.domStats?.nodes,
    run.domStats?.guardedSlides,
    run.metrics?.JSHeapUsedSize,
    run.metrics?.LayoutCount,
    run.metrics?.RecalcStyleCount,
    run.metrics?.ScriptDuration,
    run.metrics?.TaskDuration,
    run.resourceStats?.count,
    run.resourceStats?.encoded,
    run.resourceStats?.failed,
    run.resourceStats?.pending,
    run.webVitals?.longTasks?.count,
    run.webVitals?.longTasks?.blockingMs,
    run.webVitals?.longTasks?.totalMs,
  ];
  if (requiredValues.some((value) => !Number.isFinite(Number(value)))) {
    throw new TypeError("Profile run is missing required numeric metrics.");
  }
  if (requiredValues.some((value) => value === null || value === "")) {
    throw new TypeError("Profile run is missing required numeric metrics.");
  }
  const requiredObservedValues = [
    run.webVitals?.cls,
    run.webVitals?.fcpMs,
    run.webVitals?.lcpMs,
  ];
  if (
    requiredObservedValues.some(
      (value) =>
        value === null || value === "" || !Number.isFinite(Number(value)),
    )
  ) {
    throw new TypeError(
      "Profile run is missing required observed performance metrics.",
    );
  }
}

function formatStats(stats, unit) {
  if (stats.count === 0) return "n=0";
  const value = formatNumber(stats.median, unit);
  const spread =
    stats.count === 1 ? "" : `, IQR ${formatNumber(stats.iqr, unit)}`;
  return `${value} (n=${stats.count}${spread})`;
}

function formatPercentStats(stats) {
  if (stats.count === 0) return "n=0";
  const sign = stats.median > 0 ? "+" : "";
  const spread = stats.count === 1 ? "" : `, IQR ${stats.iqr.toFixed(1)} pp`;
  return `${sign}${stats.median.toFixed(1)}% (n=${stats.count}${spread})`;
}

function formatNumber(value, unit) {
  if (value === null) return "n/a";
  if (unit === "bytes") {
    if (Math.abs(value) >= 1024 * 1024)
      return `${(value / 1024 / 1024).toFixed(1)} MB`;
    if (Math.abs(value) >= 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${formatDecimal(value)} B`;
  }
  if (unit === "milliseconds") return `${formatDecimal(value)} ms`;
  if (unit === "seconds") return `${formatDecimal(value)} s`;
  return formatDecimal(value);
}

function formatDecimal(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(3);
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? round(number) : null;
}

function finiteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function numericArray(value, { nonNegative = false } = {}) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item !== null && item !== undefined && item !== "")
    .map(Number)
    .filter((item) => Number.isFinite(item) && (!nonNegative || item >= 0));
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}
