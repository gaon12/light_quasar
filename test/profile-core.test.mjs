import assert from "node:assert/strict";
import test from "node:test";

import {
  buildRunSchedule,
  buildStatisticalSummary,
  campaignExitCode,
  createArtifactFilename,
  createNetworkCollector,
  formatSummaryForConsole,
  isCriticalPendingRequest,
  parsePositiveInteger,
  parseTargetUrls,
  percentile,
  resolveArtifactPath,
  runCampaign,
  summarizeObservedMetrics,
  summarizeSamples,
} from "../scripts/profile-core.mjs";

test("target parsing accepts only credential-free Quasarzone HTTPS URLs", () => {
  assert.deepEqual(
    parseTargetUrls(
      " https://quasarzone.com/, https://www.quasarzone.com/bbs/qb_free#latest, https://quasarzone.com/ ",
    ),
    ["https://quasarzone.com/", "https://www.quasarzone.com/bbs/qb_free"],
  );

  for (const value of [
    "",
    "about:blank",
    "http://quasarzone.com/",
    "https://example.com/",
    "https://user:pass@quasarzone.com/",
    "not a url",
  ]) {
    assert.throws(() => parseTargetUrls(value));
  }
});

test("positive integer parsing rejects coercion, fractions, and excessive runs", () => {
  assert.equal(parsePositiveInteger("5", "pairs"), 5);
  for (const value of [
    true,
    0,
    -1,
    1.5,
    "1.5",
    "none",
    101,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.throws(() => parsePositiveInteger(value, "pairs"));
  }
});

test("run schedule alternates AB and BA order for every pair", () => {
  assert.deepEqual(buildRunSchedule(3), [
    { label: "baseline", orderIndex: 0, pairIndex: 0, withExtension: false },
    { label: "light-quasar", orderIndex: 1, pairIndex: 0, withExtension: true },
    { label: "light-quasar", orderIndex: 0, pairIndex: 1, withExtension: true },
    { label: "baseline", orderIndex: 1, pairIndex: 1, withExtension: false },
    { label: "baseline", orderIndex: 0, pairIndex: 2, withExtension: false },
    { label: "light-quasar", orderIndex: 1, pairIndex: 2, withExtension: true },
  ]);
});

test("artifact filenames stay unique, bounded, and inside the run directory", () => {
  const values = [];
  for (let urlIndex = 0; urlIndex < 2; urlIndex += 1) {
    for (const step of buildRunSchedule(3)) {
      values.push(
        createArtifactFilename({
          ...step,
          url:
            urlIndex === 0
              ? "https://quasarzone.com/"
              : "https://quasarzone.com/bbs/qb_free?page=2",
          urlIndex,
        }),
      );
    }
  }

  assert.equal(
    new Set(values.map((value) => value.toLowerCase())).size,
    values.length,
  );
  assert.ok(
    values.every((value) => value.endsWith(".png") && value.length < 180),
  );
  assert.ok(values.some((value) => value.includes("home")));
  assert.ok(values.some((value) => value.includes("bbs-qb-free-page-2")));
  assert.match(
    resolveArtifactPath("C:\\repo\\reports\\run", values[0]),
    /^C:\\repo\\reports\\run\\/i,
  );
  assert.throws(() =>
    resolveArtifactPath("C:\\repo\\reports\\run", "..\\escape.png"),
  );
  assert.throws(() =>
    createArtifactFilename({
      label: "../../escape",
      orderIndex: 0,
      pairIndex: 0,
      url: "https://quasarzone.com/",
      urlIndex: 0,
    }),
  );
});

test("CDP network aggregation handles redirects, failures, pending requests, and bytes once", () => {
  const collector = createNetworkCollector();
  collector.requestWillBeSent({
    request: { method: "GET", url: "https://quasarzone.com/start" },
    requestId: "doc",
    type: "Document",
  });
  collector.requestWillBeSent({
    redirectResponse: {
      encodedDataLength: 361,
      protocol: "h2",
      status: 302,
      url: "https://quasarzone.com/start",
    },
    request: { method: "GET", url: "https://quasarzone.com/final" },
    requestId: "doc",
    type: "Document",
  });
  collector.responseReceived({
    requestId: "doc",
    response: {
      protocol: "h2",
      status: 200,
      url: "https://quasarzone.com/final",
    },
    type: "Document",
  });
  collector.loadingFinished({ encodedDataLength: 2_246, requestId: "doc" });
  collector.loadingFinished({ encodedDataLength: 999_999, requestId: "doc" });

  collector.requestWillBeSent({
    request: { method: "GET", url: "https://cdn.example/fail.js" },
    requestId: "script",
    type: "Script",
  });
  collector.loadingFailed({
    blockedReason: "inspector",
    canceled: true,
    errorText: "net::ERR_BLOCKED_BY_CLIENT",
    requestId: "script",
    type: "Script",
  });

  collector.requestWillBeSent({
    request: { method: "GET", url: "https://quasarzone.com/pending" },
    requestId: "pending",
    type: "XHR",
  });

  const summary = collector.summarize();
  assert.equal(summary.count, 4);
  assert.equal(summary.encoded, 2_607);
  assert.equal(summary.failed, 1);
  assert.equal(summary.pending, 1);
  assert.deepEqual(summary.byStatus, { 200: 1, 302: 1 });
  assert.deepEqual(summary.byType.document, {
    count: 2,
    encoded: 2_607,
    failed: 0,
    pending: 0,
  });
  assert.deepEqual(summary.byType.script, {
    count: 1,
    encoded: 0,
    failed: 1,
    pending: 0,
  });
  assert.equal(summary.failures[0].type, "script");
  assert.equal(summary.pendingRequests[0].type, "xhr");
  assert.deepEqual(
    summary.requests
      .filter((request) => request.requestId === "doc")
      .map((request) => ({
        encoded: request.encoded,
        hopIndex: request.hopIndex,
        redirect: request.redirect,
        status: request.status,
        url: request.url,
      })),
    [
      {
        encoded: 361,
        hopIndex: 0,
        redirect: true,
        status: 302,
        url: "https://quasarzone.com/start",
      },
      {
        encoded: 2_246,
        hopIndex: 1,
        redirect: false,
        status: 200,
        url: "https://quasarzone.com/final",
      },
    ],
  );
});

test("only the main document and render-critical resources make pending accounting fatal", () => {
  assert.equal(
    isCriticalPendingRequest({ frameId: "main", type: "document" }, "main"),
    true,
  );
  assert.equal(
    isCriticalPendingRequest(
      { frameId: "advert-frame", type: "document" },
      "main",
    ),
    false,
  );
  assert.equal(
    isCriticalPendingRequest(
      { frameId: "advert-frame", type: "script" },
      "main",
    ),
    true,
  );
  assert.equal(
    isCriticalPendingRequest({ frameId: "main", type: "fetch" }, "main"),
    false,
  );
});

test("observed performance data preserves missing values and calculates session-window CLS", () => {
  assert.deepEqual(
    summarizeObservedMetrics({
      fcpMs: 1234.56,
      interactionDurations: [],
      layoutShifts: [
        { hadRecentInput: false, startTime: 100, value: 0.1 },
        { hadRecentInput: false, startTime: 500, value: 0.05 },
        { hadRecentInput: false, startTime: 2_000, value: 0.2 },
        { hadRecentInput: true, startTime: 2_100, value: 0.9 },
      ],
      lcpElement: { tagName: "IMG", url: "https://example/image.png" },
      lcpMs: 2345.67,
      longTaskDurations: [40, 75.5, 250],
    }),
    {
      cls: 0.2,
      fcpMs: 1234.56,
      lcpElement: { tagName: "IMG", url: "https://example/image.png" },
      lcpMs: 2345.67,
      longTasks: { blockingMs: 225.5, count: 3, maxMs: 250, totalMs: 365.5 },
      observedInpCandidateMs: null,
      observedInteractionCount: 0,
    },
  );

  const missing = summarizeObservedMetrics({
    cls: null,
    fcpMs: "",
    lcpMs: undefined,
  });
  assert.equal(missing.cls, null);
  assert.equal(missing.fcpMs, null);
  assert.equal(missing.lcpMs, null);
  assert.equal(
    summarizeObservedMetrics({
      layoutShifts: [],
      supportedEntryTypes: ["paint", "longtask"],
    }).cls,
    null,
  );

  const interactions = summarizeObservedMetrics({
    interactionDurations: Array.from({ length: 51 }, (_, index) => index + 1),
  });
  assert.equal(interactions.observedInpCandidateMs, 50);
  assert.equal(interactions.observedInteractionCount, 51);

  assert.equal(
    summarizeObservedMetrics({
      layoutShifts: [
        { hadRecentInput: false, startTime: 0, value: 0.1 },
        { hadRecentInput: false, startTime: 1_000, value: 0.2 },
      ],
    }).cls,
    0.2,
  );
  assert.equal(
    summarizeObservedMetrics({
      layoutShifts: [
        { hadRecentInput: false, startTime: 0, value: 0.1 },
        { hadRecentInput: false, startTime: 5_000, value: 0.15 },
      ],
    }).cls,
    0.15,
  );
});

test("median and interpolated IQR handle signed, odd, even, and missing samples", () => {
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
  assert.deepEqual(summarizeSamples([-4, -2, 2, 4]), {
    count: 4,
    iqr: 5,
    max: 4,
    median: 0,
    min: -4,
    q1: -2.5,
    q3: 2.5,
  });
  assert.equal(summarizeSamples([1, 3, 2]).median, 2);
  assert.equal(summarizeSamples([null, undefined, "not-a-number"]).count, 0);
  for (const fraction of [-0.1, 1.1, Number.NaN]) {
    assert.throws(() => percentile([1, 2], fraction));
  }
  assert.throws(() => percentile(null, 0.5));
});

test("statistical summary includes only complete pairs and keeps absolute zero-baseline deltas", () => {
  const runs = [
    profileRun("baseline", 0, 100, 0),
    profileRun("light-quasar", 0, 80, 0.01),
    profileRun("light-quasar", 1, 90, 0),
    profileRun("baseline", 1, 120, 0),
    profileRun("baseline", 2, 10_000, 0),
  ];
  const summary = buildStatisticalSummary(runs, 3);
  const domRow = summary.find((row) => row.metric === "DOM nodes");
  const clsRow = summary.find((row) => row.metric === "CLS");

  assert.equal(domRow.baseline.median, 110);
  assert.equal(domRow.light.median, 85);
  assert.equal(domRow.pairedPercentChange.median, -22.5);
  assert.equal(domRow.completePairCount, 2);
  assert.equal(domRow.expectedPairCount, 3);
  assert.equal(clsRow.pairedAbsoluteChange.max, 0.01);
  assert.equal(clsRow.pairedPercentChange.count, 0);
});

test("encoded byte comparisons are invalidated by failed or pending requests", () => {
  const baseline = profileRun("baseline", 0, 100, 0);
  const light = profileRun("light-quasar", 0, 90, 0);
  baseline.resourceStats.failed = 1;
  const row = buildStatisticalSummary([baseline, light]).find(
    (entry) => entry.metric === "Encoded resource bytes",
  );
  assert.equal(row.baseline.count, 0);
  assert.equal(row.light.count, 0);
  assert.equal(row.pairedAbsoluteChange.count, 0);
});

test("console summary exposes sample sizes and formats bytes only as byte units", () => {
  const summary = buildStatisticalSummary([
    profileRun("baseline", 0, 2_000_000, 0),
    profileRun("light-quasar", 0, 1_900_000, 0),
  ]);
  const formatted = formatSummaryForConsole(summary);
  const domRow = formatted.find((row) => row.metric === "DOM nodes");
  const heapRow = formatted.find((row) => row.metric === "JS heap used");
  assert.match(domRow.baseline, /2000000 \(n=1\)/);
  assert.doesNotMatch(domRow.baseline, /MB/);
  assert.match(heapRow.baseline, /MB \(n=1\)/);
  assert.equal(domRow["complete pairs"], "1/1");
});

test("campaign preserves partial successes, rejects malformed results, and fixes schedule metadata", async () => {
  const observed = [];
  const result = await runCampaign({
    onResult(value) {
      observed.push(value.error ? "error" : "run");
    },
    runOne: async ({ label, pairIndex }) => {
      if (label === "light-quasar" && pairIndex === 0) {
        throw new Error("forced failure");
      }
      if (label === "baseline" && pairIndex === 1) return null;
      return {
        ...profileRun("wrong", 99, 100, 0),
        label: "wrong",
        pairIndex: 99,
      };
    },
    schedule: buildRunSchedule(2),
    urls: ["https://quasarzone.com/"],
  });

  assert.equal(result.failed, true);
  assert.equal(campaignExitCode(result), 1);
  assert.equal(result.reports[0].runs.length, 2);
  assert.equal(result.reports[0].errors.length, 2);
  assert.equal(result.reports[0].runs[0].pairIndex, 0);
  assert.equal(result.reports[0].runs[0].label, "baseline");
  assert.deepEqual(observed, ["run", "error", "run", "error"]);
});

test("campaign rejects a run that is missing required paint metrics", async () => {
  const result = await runCampaign({
    runOne: async ({ label, pairIndex }) => {
      const run = profileRun(label, pairIndex, 100, 0);
      run.webVitals.lcpMs = null;
      return run;
    },
    schedule: buildRunSchedule(1),
    urls: ["https://quasarzone.com/"],
  });
  assert.equal(result.failed, true);
  assert.equal(result.reports[0].runs.length, 0);
  assert.equal(result.reports[0].errors.length, 2);
  assert.match(
    result.reports[0].errors[0].error.message,
    /required observed performance metrics/,
  );
});

test("report persistence failures reject instead of being mislabeled as profile failures", async () => {
  let callbacks = 0;
  await assert.rejects(
    runCampaign({
      onResult() {
        callbacks += 1;
        throw new Error("disk full");
      },
      runOne: async ({ label, pairIndex }) =>
        profileRun(label, pairIndex, 100, 0),
      schedule: buildRunSchedule(1),
      urls: ["https://quasarzone.com/"],
    }),
    /disk full/,
  );
  assert.equal(callbacks, 1);
});

test("campaign rejects empty or duplicate schedules and empty URL lists", async () => {
  const runOne = async ({ label, pairIndex }) =>
    profileRun(label, pairIndex, 100, 0);
  await assert.rejects(runCampaign({ runOne, schedule: [], urls: ["url"] }));
  await assert.rejects(
    runCampaign({ runOne, schedule: buildRunSchedule(1), urls: [] }),
  );
  await assert.rejects(
    runCampaign({
      runOne,
      schedule: [buildRunSchedule(1)[0], buildRunSchedule(1)[0]],
      urls: ["url"],
    }),
  );
  assert.equal(campaignExitCode({ failed: false }), 0);
});

function profileRun(label, pairIndex, nodes, cls) {
  return {
    domStats: { guardedSlides: 0, nodes },
    label,
    metrics: {
      JSHeapUsedSize: nodes,
      LayoutCount: nodes,
      RecalcStyleCount: nodes,
      ScriptDuration: nodes,
      TaskDuration: nodes,
    },
    pairIndex,
    resourceStats: { count: nodes, encoded: nodes, failed: 0, pending: 0 },
    webVitals: {
      cls,
      fcpMs: nodes,
      lcpMs: nodes,
      longTasks: { blockingMs: 0, count: 0, maxMs: 0, totalMs: 0 },
      observedInpCandidateMs: null,
      observedInteractionCount: 0,
    },
  };
}
