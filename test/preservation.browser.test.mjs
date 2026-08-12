import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const coreSource = await readFile(
  path.join(projectRoot, "extension/src/optimizer-core.js"),
  "utf8",
);
const contentSource = await readFile(
  path.join(projectRoot, "extension/src/content.js"),
  "utf8",
);
const extensionCss = await readFile(
  path.join(projectRoot, "extension/src/styles.css"),
  "utf8",
);
const browserPath = await findBrowser();
let browser;

before(async () => {
  assert.ok(
    browserPath,
    "Chrome or Edge is required for preservation browser tests",
  );
  browser = await puppeteer.launch({
    executablePath: browserPath,
    headless: true,
    args: [
      "--disable-background-networking",
      "--no-first-run",
      "--window-size=1200,800",
    ],
  });
});

after(async () => {
  await browser?.close();
});

test("preserves DOM identity, behavior, author hints, ads, geometry, and accessibility", async () => {
  const fixture = await createFixturePage();
  const { page } = fixture;
  const client = await page.createCDPSession();
  const baselineAx = normalizeAccessibilityTree(
    await client.send("Accessibility.getFullAXTree"),
  );

  await injectOptimizer(page);
  await page.waitForFunction(
    () => document.querySelectorAll(".qzl-native-slick-guard").length === 2,
  );

  const preserved = await page.evaluate(compareFixtureState);
  assert.deepEqual(preserved.problems, []);
  assert.equal(preserved.childListMutations, 0);
  assert.equal(preserved.originalNodeCount, preserved.currentNodeCount);

  const optimizedState = await page.evaluate(() => {
    const normalSlides = [
      ...document.querySelectorAll("#normal-slider .slick-slide"),
    ];
    const hiddenSlides = normalSlides.filter(
      (slide) => slide.getAttribute("aria-hidden") === "true",
    );
    const adRect = document.querySelector("#ad-slot").getBoundingClientRect();

    return {
      activeGuarded: normalSlides[0].classList.contains(
        "qzl-native-slick-guard",
      ),
      adGuardCount: document.querySelectorAll(
        "#ad-slot .qzl-native-slick-guard",
      ).length,
      adRect: rectData(adRect),
      authorMedia: {
        decoding: document
          .querySelector("#author-image")
          .getAttribute("decoding"),
        fetchPriority: document
          .querySelector("#author-image")
          .getAttribute("fetchpriority"),
        frameLoading: document
          .querySelector("#author-frame")
          .getAttribute("loading"),
        imageLoading: document
          .querySelector("#author-image")
          .getAttribute("loading"),
        videoPreload: document
          .querySelector("#author-video")
          .getAttribute("preload"),
      },
      hiddenComputed: hiddenSlides.map((slide) => ({
        contentVisibility: getComputedStyle(slide).contentVisibility,
        intrinsicSize: getComputedStyle(slide).containIntrinsicSize,
      })),
      hiddenRects: hiddenSlides.map((slide) =>
        rectData(slide.getBoundingClientRect()),
      ),
    };

    function rectData(rect) {
      return { height: rect.height, width: rect.width, x: rect.x, y: rect.y };
    }
  });

  assert.equal(optimizedState.activeGuarded, false);
  assert.equal(optimizedState.adGuardCount, 0);
  assert.deepEqual(optimizedState.authorMedia, {
    decoding: "sync",
    fetchPriority: "high",
    frameLoading: "eager",
    imageLoading: "eager",
    videoPreload: "auto",
  });
  assert.ok(
    optimizedState.hiddenComputed.every(
      (style) => style.contentVisibility === "auto",
    ),
  );
  assert.ok(
    optimizedState.hiddenComputed.every((style) =>
      style.intrinsicSize.includes("240px"),
    ),
  );
  assertRectsEqual(optimizedState.hiddenRects, preserved.hiddenRects);
  assertRectEqual(optimizedState.adRect, preserved.adRect);

  const afterAx = normalizeAccessibilityTree(
    await client.send("Accessibility.getFullAXTree"),
  );
  assert.deepEqual(afterAx, baselineAx);

  const behavior = await page.evaluate(async () => {
    document.querySelector("#behavior-button").click();
    document.querySelector("#fixture-form").requestSubmit();
    document.querySelector("#ad-link").click();
    await new Promise((resolve) => setTimeout(resolve, 80));

    return {
      activeElement: document.activeElement.id,
      adClicks: window.__fixture.adClicks,
      buttonClicks: window.__fixture.buttonClicks,
      customElementConnections: window.__fixture.customElementConnections,
      formData: window.__fixture.formData,
      frameIdentity:
        document.querySelector("#author-frame").contentWindow ===
        window.__fixture.frameWindow,
      intervalTicks: window.__fixture.intervalTicks,
      rafTicks: window.__fixture.rafTicks,
      selectionEnd: document.querySelector("#query").selectionEnd,
      selectionStart: document.querySelector("#query").selectionStart,
      submits: window.__fixture.submits,
      timeoutTicks: window.__fixture.timeoutTicks,
    };
  });

  assert.deepEqual(behavior, {
    activeElement: "query",
    adClicks: 1,
    buttonClicks: 1,
    customElementConnections: 1,
    formData: "query=light",
    frameIdentity: true,
    intervalTicks: 3,
    rafTicks: 1,
    selectionEnd: 4,
    selectionStart: 1,
    submits: 1,
    timeoutTicks: 1,
  });

  await page.evaluate(() => {
    const [previous, next] = document.querySelectorAll(
      "#normal-slider .slick-slide",
    );
    previous.classList.remove("slick-active");
    previous.setAttribute("aria-hidden", "true");
    next.classList.add("slick-active");
    next.setAttribute("aria-hidden", "false");
  });
  await page.waitForFunction(
    () =>
      document.querySelectorAll("#normal-slider .qzl-native-slick-guard")
        .length === 3,
  );

  const transitionState = await page.evaluate(() => {
    const [previous, next] = document.querySelectorAll(
      "#normal-slider .slick-slide",
    );
    return {
      nextContentVisibility: getComputedStyle(next).contentVisibility,
      previousContentVisibility: getComputedStyle(previous).contentVisibility,
      previousGuarded: previous.classList.contains("qzl-native-slick-guard"),
    };
  });
  assert.deepEqual(transitionState, {
    nextContentVisibility: "visible",
    previousContentVisibility: "auto",
    previousGuarded: true,
  });
  await page.evaluate(() => {
    document.querySelector("#normal-slider").classList.add("slick-vertical");
  });
  await page.waitForFunction(
    () => document.querySelectorAll(".qzl-native-slick-guard").length === 0,
  );
  const revokedState = await page.evaluate(() => {
    const slider = document.querySelector("#normal-slider");
    const [previous, next] = slider.querySelectorAll(".slick-slide");
    return {
      blockProperties: slider.querySelectorAll(
        "[style*='--qzl-intrinsic-block-size']",
      ).length,
      inlineProperties: slider.querySelectorAll(
        "[style*='--qzl-intrinsic-inline-size']",
      ).length,
      nextActive: next.classList.contains("slick-active"),
      nextHidden: next.getAttribute("aria-hidden"),
      previousActive: previous.classList.contains("slick-active"),
      previousHidden: previous.getAttribute("aria-hidden"),
      vertical: slider.classList.contains("slick-vertical"),
    };
  });
  assert.deepEqual(revokedState, {
    blockProperties: 0,
    inlineProperties: 0,
    nextActive: true,
    nextHidden: "false",
    previousActive: false,
    previousHidden: "true",
    vertical: true,
  });
  assert.deepEqual(fixture.errors, []);

  await client.detach();
  await page.close();
});

test("rolls back every owned mutation and stops when an optimization write fails", async () => {
  const fixture = await createFixturePage();
  const { page } = fixture;

  await page.evaluate(() => {
    const prototype = CSSStyleDeclaration.prototype;
    const original = prototype.setProperty;
    let qzlWrites = 0;

    prototype.setProperty = function setProperty(name, value, priority) {
      if (name.startsWith("--qzl-") && ++qzlWrites === 3) {
        window.__qzlFaultTriggered = true;
        throw new Error("intentional optimizer write failure");
      }
      return original.call(this, name, value, priority);
    };
    window.__restoreSetProperty = () => {
      prototype.setProperty = original;
    };
  });

  await injectOptimizer(page);
  await page.waitForFunction(() => window.__qzlFaultTriggered === true);
  await page.evaluate(() => window.__restoreSetProperty());
  await new Promise((resolve) => setTimeout(resolve, 100));

  const rollbackState = await page.evaluate(() => ({
    blockProperties: document.querySelectorAll(
      "[style*='--qzl-intrinsic-block-size']",
    ).length,
    guardCount: document.querySelectorAll(".qzl-native-slick-guard").length,
    inlineProperties: document.querySelectorAll(
      "[style*='--qzl-intrinsic-inline-size']",
    ).length,
    preservation: window.compareState(),
  }));

  assert.equal(rollbackState.blockProperties, 0);
  assert.equal(rollbackState.guardCount, 0);
  assert.equal(rollbackState.inlineProperties, 0);
  assert.deepEqual(rollbackState.preservation.problems, []);

  await page.evaluate(() => {
    document
      .querySelector(".content-board-area")
      .append(window.createDynamicSlider(999));
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(
    await page.evaluate(
      () => document.querySelectorAll(".qzl-native-slick-guard").length,
    ),
    0,
  );
  assert.deepEqual(fixture.errors, []);
  await page.close();
});

test("cleans up lifecycle listeners when observer installation fails", async () => {
  const fixture = await createFixturePage();
  const { page } = fixture;

  await page.evaluate(() => {
    const originalAdd = window.addEventListener;
    const originalRemove = window.removeEventListener;
    const OriginalMutationObserver = window.MutationObserver;
    window.__listenerAdds = 0;
    window.__listenerRemoves = 0;

    window.addEventListener = function addEventListener(...args) {
      window.__listenerAdds += 1;
      return originalAdd.apply(this, args);
    };
    window.removeEventListener = function removeEventListener(...args) {
      window.__listenerRemoves += 1;
      return originalRemove.apply(this, args);
    };
    window.MutationObserver = class ThrowingMutationObserver extends (
      OriginalMutationObserver
    ) {
      observe() {
        throw new Error("intentional observer installation failure");
      }
    };
    window.__restoreObserverEnvironment = () => {
      window.addEventListener = originalAdd;
      window.removeEventListener = originalRemove;
      window.MutationObserver = OriginalMutationObserver;
    };
  });

  await injectOptimizer(page);
  const cleanupState = await page.evaluate(() => {
    const state = {
      adds: window.__listenerAdds,
      guards: document.querySelectorAll(".qzl-native-slick-guard").length,
      removes: window.__listenerRemoves,
    };
    window.__restoreObserverEnvironment();
    return state;
  });

  assert.deepEqual(cleanupState, { adds: 2, guards: 0, removes: 2 });
  assert.deepEqual(fixture.errors, []);
  await page.close();
});

test("compare-and-swap rollback preserves a site's newer CSS priority", async () => {
  const fixture = await createFixturePage();
  const { page } = fixture;

  await injectOptimizer(page);
  await page.waitForFunction(
    () => document.querySelectorAll(".qzl-native-slick-guard").length === 2,
  );
  await page.evaluate(() => {
    const slide = document.querySelector("#normal-slider [aria-hidden='true']");
    const value = slide.style.getPropertyValue("--qzl-intrinsic-inline-size");
    slide.style.setProperty("--qzl-intrinsic-inline-size", value, "important");
    window.dispatchEvent(new Event("resize"));
  });

  const casState = await page.evaluate(() => {
    const slide = document.querySelector("#normal-slider [aria-hidden='true']");
    return {
      blockSize: slide.style.getPropertyValue("--qzl-intrinsic-block-size"),
      guard: slide.classList.contains("qzl-native-slick-guard"),
      inlinePriority: slide.style.getPropertyPriority(
        "--qzl-intrinsic-inline-size",
      ),
      inlineSize: slide.style.getPropertyValue("--qzl-intrinsic-inline-size"),
    };
  });

  assert.deepEqual(casState, {
    blockSize: "",
    guard: false,
    inlinePriority: "important",
    inlineSize: "240px",
  });
  assert.deepEqual(fixture.errors, []);
  await page.close();
});

test("revokes all guards when a verified slider hydrates sponsored content", async () => {
  const fixture = await createFixturePage();
  const { page } = fixture;

  await injectOptimizer(page);
  await page.waitForFunction(
    () => document.querySelectorAll(".qzl-native-slick-guard").length === 2,
  );
  await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "/story";
    link.textContent = "story";
    document.querySelector("#normal-slider [aria-hidden='true']").append(link);
    link.href = "https://ads.example/creative";
  });
  await page.waitForFunction(
    () => document.querySelectorAll(".qzl-native-slick-guard").length === 0,
  );

  const sponsoredState = await page.evaluate(() => ({
    guardCount: document.querySelectorAll(".qzl-native-slick-guard").length,
    href: document.querySelector("#normal-slider [aria-hidden='true'] a").href,
    ownedStyles: document.querySelectorAll("#normal-slider [style*='--qzl-']")
      .length,
  }));
  assert.deepEqual(sponsoredState, {
    guardCount: 0,
    href: "https://ads.example/creative",
    ownedStyles: 0,
  });
  assert.deepEqual(fixture.errors, []);
  await page.close();
});

test("processes 100 dynamic roots without falling back to a document-wide rescan or long task", async () => {
  const fixture = await createFixturePage({ includeSliders: false });
  const { page } = fixture;

  await injectOptimizer(page);
  await new Promise((resolve) => setTimeout(resolve, 300));

  await page.evaluate(() => {
    const original = Document.prototype.querySelectorAll;
    window.__documentQueryCount = 0;
    Document.prototype.querySelectorAll = function querySelectorAll(selector) {
      if (this === document) window.__documentQueryCount += 1;
      return original.call(this, selector);
    };
    window.__restoreDocumentQuery = () => {
      Document.prototype.querySelectorAll = original;
    };

    const fragment = document.createDocumentFragment();
    for (let index = 0; index < 100; index += 1)
      fragment.append(window.createDynamicSlider(index));
    window.__dynamicSliderFragment = fragment;
  });

  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );

  await page.evaluate(() => {
    window.__extensionLongTasks = [];
    if (typeof PerformanceObserver === "function") {
      window.__longTaskObserver = new PerformanceObserver((list) => {
        window.__extensionLongTasks.push(
          ...list.getEntries().map((entry) => entry.duration),
        );
      });
      try {
        window.__longTaskObserver.observe({ type: "longtask" });
      } catch {
        window.__longTaskObserver = null;
      }
    }

    document
      .querySelector(".content-board-area")
      .append(window.__dynamicSliderFragment);
    delete window.__dynamicSliderFragment;
  });

  await page.waitForFunction(
    () =>
      document.body.querySelectorAll(".qzl-native-slick-guard").length === 100,
    { timeout: 10_000 },
  );

  const dynamicState = await page.evaluate(() => {
    const state = {
      documentQueries: window.__documentQueryCount,
      guardCount: document.body.querySelectorAll(".qzl-native-slick-guard")
        .length,
      longTasks: window.__extensionLongTasks,
    };
    window.__longTaskObserver?.disconnect();
    window.__restoreDocumentQuery();
    return state;
  });

  assert.equal(dynamicState.documentQueries, 0);
  assert.equal(dynamicState.guardCount, 100);
  assert.deepEqual(dynamicState.longTasks, []);
  assert.deepEqual(fixture.errors, []);
  await page.close();
});

async function createFixturePage({ includeSliders = true } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 1 });
  await page.setContent(fixtureHtml(includeSliders), { waitUntil: "load" });
  await page.addStyleTag({ content: extensionCss });
  await page.evaluate(initializeFixtureState);
  return { errors, page };
}

async function injectOptimizer(page) {
  await page.evaluate(coreSource);
  await page.evaluate(contentSource);
}

function initializeFixtureState() {
  window.__fixture = {
    adClicks: 0,
    buttonClicks: 0,
    childListMutations: 0,
    customElementConnections: 0,
    formData: null,
    intervalTicks: 0,
    rafTicks: 0,
    submits: 0,
    timeoutTicks: 0,
  };

  if (!customElements.get("fixture-status")) {
    customElements.define(
      "fixture-status",
      class extends HTMLElement {
        connectedCallback() {
          window.__fixture.customElementConnections += 1;
        }
      },
    );
  }

  document.querySelector("#behavior-button").addEventListener("click", () => {
    window.__fixture.buttonClicks += 1;
  });
  document
    .querySelector("#fixture-form")
    .addEventListener("submit", (event) => {
      event.preventDefault();
      window.__fixture.submits += 1;
      window.__fixture.formData = new URLSearchParams(
        new FormData(event.currentTarget),
      ).toString();
    });
  document.querySelector("#ad-link")?.addEventListener("click", (event) => {
    event.preventDefault();
    window.__fixture.adClicks += 1;
  });

  const query = document.querySelector("#query");
  query.focus();
  query.setSelectionRange(1, 4);
  window.__fixture.frameWindow =
    document.querySelector("#author-frame").contentWindow;
  window.__fixture.hiddenRects = [
    ...document.querySelectorAll("#normal-slider [aria-hidden='true']"),
  ].map(rectOf);
  const adSlot = document.querySelector("#ad-slot");
  window.__fixture.adRect = adSlot ? rectOf(adSlot) : null;

  setTimeout(() => {
    window.__fixture.timeoutTicks += 1;
  }, 10);
  const interval = setInterval(() => {
    window.__fixture.intervalTicks += 1;
    if (window.__fixture.intervalTicks === 3) clearInterval(interval);
  }, 10);
  requestAnimationFrame(() => {
    window.__fixture.rafTicks += 1;
  });

  const nodes = collectNodes();
  window.__fixture.originalNodes = nodes;
  window.__fixture.originalStates = nodes.map(snapshotNode);
  window.__fixture.html = document.documentElement;
  window.__fixture.head = document.head;
  window.__fixture.body = document.body;

  const mutationObserver = new MutationObserver((records) => {
    window.__fixture.childListMutations += records.filter(
      (record) => record.type === "childList",
    ).length;
  });
  mutationObserver.observe(document, { childList: true, subtree: true });

  window.compareState = compareState;
  window.createDynamicSlider = (index) => {
    const slider = document.createElement("section");
    slider.className =
      "slick-initialized column-content-item-area dynamic-slider";
    slider.id = `dynamic-${index}`;

    const active = document.createElement("article");
    active.className = "slick-slide slick-active";
    active.setAttribute("aria-hidden", "false");
    active.textContent = `active ${index}`;

    const hidden = document.createElement("article");
    hidden.className = "slick-slide";
    hidden.setAttribute("aria-hidden", "true");
    hidden.textContent = `hidden ${index}`;
    slider.append(active, hidden);
    return slider;
  };

  function rectOf(element) {
    const rect = element.getBoundingClientRect();
    return { height: rect.height, width: rect.width, x: rect.x, y: rect.y };
  }

  function collectNodes() {
    const nodes = [];
    const walker = document.createTreeWalker(document, NodeFilter.SHOW_ALL);
    nodes.push(walker.currentNode);
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  }

  function snapshotNode(node) {
    return {
      attributes:
        node.nodeType === Node.ELEMENT_NODE ? snapshotAttributes(node) : null,
      nextSibling: node.nextSibling,
      nodeValue: node.nodeValue,
      parentNode: node.parentNode,
      previousSibling: node.previousSibling,
    };
  }

  function snapshotAttributes(element) {
    return {
      classTokens: [...element.classList].filter(
        (token) => token !== "qzl-native-slick-guard",
      ),
      other: [...element.attributes]
        .filter(
          (attribute) =>
            attribute.name !== "class" && attribute.name !== "style",
        )
        .map((attribute) => [attribute.name, attribute.value])
        .sort(([left], [right]) => left.localeCompare(right)),
      style: [...element.style]
        .filter((property) => !property.startsWith("--qzl-"))
        .map((property) => [
          property,
          element.style.getPropertyValue(property),
          element.style.getPropertyPriority(property),
        ])
        .sort(([left], [right]) => left.localeCompare(right)),
    };
  }

  function compareState() {
    const currentNodes = collectNodes();
    const problems = [];
    const originalNodes = window.__fixture.originalNodes;
    const originalStates = window.__fixture.originalStates;

    if (document.documentElement !== window.__fixture.html)
      problems.push("html identity changed");
    if (document.head !== window.__fixture.head)
      problems.push("head identity changed");
    if (document.body !== window.__fixture.body)
      problems.push("body identity changed");
    if (currentNodes.length !== originalNodes.length)
      problems.push("node count changed");

    for (let index = 0; index < originalNodes.length; index += 1) {
      const node = originalNodes[index];
      const state = originalStates[index];
      if (currentNodes[index] !== node)
        problems.push(`node order changed at ${index}`);
      if (!node.isConnected && node !== document)
        problems.push(`node disconnected at ${index}`);
      if (node.parentNode !== state.parentNode)
        problems.push(`parent changed at ${index}`);
      if (node.previousSibling !== state.previousSibling)
        problems.push(`previous sibling changed at ${index}`);
      if (node.nextSibling !== state.nextSibling)
        problems.push(`next sibling changed at ${index}`);
      if (node.nodeValue !== state.nodeValue)
        problems.push(`node value changed at ${index}`);
      if (
        state.attributes &&
        JSON.stringify(snapshotAttributes(node)) !==
          JSON.stringify(state.attributes)
      ) {
        problems.push(`author attributes changed at ${index}`);
      }
    }

    return {
      adRect: window.__fixture.adRect,
      childListMutations: window.__fixture.childListMutations,
      currentNodeCount: currentNodes.length,
      hiddenRects: window.__fixture.hiddenRects,
      originalNodeCount: originalNodes.length,
      problems,
    };
  }
}

function compareFixtureState() {
  return window.compareState();
}

function fixtureHtml(includeSliders) {
  const sliders = includeSliders
    ? `
      <section id="normal-slider" class="slick-initialized column-content-item-area" aria-label="stories">
        <div class="slick-track">
          <article class="slick-slide slick-active" aria-hidden="false"><p>first story</p></article>
          <article class="slick-slide" aria-hidden="true"><p>second story</p></article>
          <article class="slick-slide" aria-hidden="true"><p>third story</p></article>
        </div>
        <button type="button" aria-label="next story">next</button>
      </section>
      <section id="ad-slot" data-ad-slot="top-banner">
        <a id="ad-link" href="https://sponsor.example/landing">sponsor</a>
        <div class="slick-initialized column-content-item-area">
          <div class="slick-track">
            <article class="slick-slide slick-active" aria-hidden="false"><p>ad one</p></article>
            <article class="slick-slide" aria-hidden="true"><p>ad two</p></article>
          </div>
        </div>
      </section>
      <section id="unsafe-slider" class="slick-initialized column-content-item-area">
        <div class="slick-track">
          <article class="slick-slide slick-active" aria-hidden="false"><video></video></article>
          <article class="slick-slide" aria-hidden="true"><video></video></article>
        </div>
      </section>
      <section id="descendant-ad-slider" class="slick-initialized column-content-item-area">
        <div class="slick-track">
          <article class="slick-slide slick-active" aria-hidden="false"><span class="module ad creative">ad marker</span></article>
          <article class="slick-slide" aria-hidden="true"><span>sponsored content</span></article>
        </div>
      </section>`
    : "";

  return `<!doctype html>
    <html lang="ko">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=1540,user-scalable=yes">
        <meta http-equiv="Content-Security-Policy" content="default-src 'self' data:; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'self' about:">
        <link rel="canonical" href="https://quasarzone.com/">
        <script id="state-data" type="application/json">{"preserve":true}</script>
        <style>
          * { box-sizing: border-box; }
          body { margin: 0; width: 1200px; }
          .slick-track, .dynamic-slider { display: flex; }
          .slick-slide { flex: 0 0 240px; width: 240px; height: 120px; border: 1px solid transparent; }
          #ad-slot { width: 480px; height: 160px; }
        </style>
      </head>
      <body>
        <header><h1>Original Quasar fixture</h1></header>
        <main class="content-board-area">
          <form id="fixture-form" action="/search" method="get">
            <label>Search <input id="query" name="query" value="light"></label>
            <button id="behavior-button" type="button">keep behavior</button>
          </form>
          <img id="author-image" alt="author choice" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" loading="eager" decoding="sync" fetchpriority="high">
          <iframe id="author-frame" title="original frame" loading="eager" srcdoc="<!doctype html><title>frame</title>"></iframe>
          <video id="author-video" preload="auto"></video>
          <fixture-status aria-live="polite">connected once</fixture-status>
          ${sliders}
        </main>
      </body>
    </html>`;
}

function normalizeAccessibilityTree(result) {
  const interactiveRoles = new Set([
    "button",
    "checkbox",
    "combobox",
    "link",
    "radio",
    "searchbox",
    "textbox",
  ]);

  return result.nodes
    .filter(
      (node) => node.backendDOMNodeId && interactiveRoles.has(node.role?.value),
    )
    .map((node) => ({
      backendDOMNodeId: node.backendDOMNodeId,
      ignored: node.ignored,
      name: node.name?.value ?? "",
      properties: (node.properties || [])
        .filter((property) =>
          [
            "checked",
            "disabled",
            "expanded",
            "focusable",
            "focused",
            "required",
            "selected",
          ].includes(property.name),
        )
        .map((property) => [property.name, property.value?.value])
        .sort(([left], [right]) => left.localeCompare(right)),
      role: node.role.value,
    }))
    .sort((left, right) => left.backendDOMNodeId - right.backendDOMNodeId);
}

function assertRectsEqual(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let index = 0; index < actual.length; index += 1)
    assertRectEqual(actual[index], expected[index]);
}

function assertRectEqual(actual, expected) {
  for (const key of ["height", "width", "x", "y"]) {
    assert.ok(
      Math.abs(actual[key] - expected[key]) <= 0.5,
      `${key} changed: ${expected[key]} -> ${actual[key]}`,
    );
  }
}

async function findBrowser() {
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Keep looking for a supported local browser.
    }
  }
  return null;
}
