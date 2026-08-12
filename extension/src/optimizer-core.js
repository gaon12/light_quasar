(() => {
  "use strict";

  const factoryName = "__qzlCreatePreservingOptimizer";
  const containerSelector = ".content-board-area";
  const verifiedSliderClasses = [
    "column-content-item-area",
    "carousel-grid-content-wrap",
    "news-content-item-area",
    "forum-latest-list-area",
    "best-content-item-area",
    "hotdeal-content-area",
  ];
  const sliderLocalSelector = verifiedSliderClasses
    .map((className) => `.${className}.slick-initialized:not(.slick-vertical)`)
    .join(",");
  const slideSelector = ".slick-slide";
  const guardClass = "qzl-native-slick-guard";
  const inlineSizeProperty = "--qzl-intrinsic-inline-size";
  const blockSizeProperty = "--qzl-intrinsic-block-size";
  const maxQueuedRoots = 512;
  const maxJournalEntries = 4096;
  const maxRootsPerSlice = 64;
  const maxSliceMs = 4;
  const maxSlidesPerSlider = 64;
  const adTokenPattern =
    /(^|[\s_-])(ad|ads|advert|advertisement|banner|sponsor|sponsored)(?=$|[\s_-])/i;
  const adUrlPattern =
    /(^|[./_-])(ads?|adserver|doubleclick|contentsfeed|creative|realmedia|sponsor)([./?&=_-]|$)/i;
  const unsafeSlideContentSelector = [
    "iframe",
    "object",
    "embed",
    "video",
    "canvas",
    "form",
    "input",
    "textarea",
    "select",
    "button",
    "dialog",
    "[contenteditable='true']",
    "[aria-live]",
  ].join(",");

  function createPreservingOptimizer(environment) {
    const pageWindow = environment?.window;
    const pageDocument = environment?.document;
    const journal = createMutationJournal(maxJournalEntries);
    const guardedSlides = new WeakSet();
    const queuedRoots = new Set();
    const cleanups = [];
    const observedContainers = new WeakSet();
    let containerObserver = null;
    let documentObserver = null;
    let scheduledHandle = null;
    let scheduledWithIdleCallback = false;
    let started = false;
    let stopped = false;

    function start() {
      if (started || stopped || !pageWindow || !pageDocument?.documentElement)
        return;
      if (!supportsContainment(pageWindow)) return;

      started = true;

      try {
        installLifecycleHandlers();

        if (pageDocument.readyState === "complete") {
          activate();
        } else {
          listen(pageWindow, "load", activate, { once: true });
        }
      } catch {
        failClosed();
      }
    }

    function activate() {
      try {
        installMutationObservers();
        discoverContainers(pageDocument);
      } catch {
        failClosed();
      }
    }

    function stop({ rollback = true } = {}) {
      if (stopped) return;
      stopped = true;
      queuedRoots.clear();
      cancelScheduledDrain();
      containerObserver?.disconnect();
      documentObserver?.disconnect();
      containerObserver = null;
      documentObserver = null;

      for (let index = cleanups.length - 1; index >= 0; index -= 1) {
        try {
          cleanups[index]();
        } catch {
          // A page-owned listener implementation must not prevent rollback.
        }
      }
      cleanups.length = 0;

      if (rollback) journal.rollback();
    }

    function failClosed() {
      stop({ rollback: true });
    }

    function installLifecycleHandlers() {
      listen(pageWindow, "pagehide", () => stop({ rollback: true }), {
        once: true,
      });
      listen(pageWindow, "resize", () => stop({ rollback: true }), {
        once: true,
      });
    }

    function installMutationObservers() {
      if (typeof pageWindow.MutationObserver !== "function") return;

      documentObserver = new pageWindow.MutationObserver((records) => {
        try {
          for (const record of records) {
            for (const node of record.addedNodes) {
              if (node.nodeType === pageWindow.Node.ELEMENT_NODE)
                discoverContainers(node);
            }
          }
        } catch {
          failClosed();
        }
      });

      containerObserver = new pageWindow.MutationObserver((records) => {
        try {
          for (const record of records) {
            if (record.type === "childList") {
              for (const node of record.addedNodes) {
                if (node.nodeType === pageWindow.Node.ELEMENT_NODE)
                  enqueue(node);
              }
              continue;
            }

            const target = record.target;
            if (isOwnedClassMutation(record)) continue;
            if (isSliderMutationTarget(target)) enqueue(target);
          }
        } catch {
          failClosed();
        }
      });

      documentObserver.observe(pageDocument.documentElement, {
        childList: true,
        subtree: true,
      });
    }

    function discoverContainers(root) {
      if (stopped || !isQueryableRoot(root)) return;

      const containers = new Set();
      if (
        root.nodeType === pageWindow.Node.ELEMENT_NODE &&
        root.matches(containerSelector)
      ) {
        containers.add(root);
      }
      root
        .querySelectorAll?.(containerSelector)
        .forEach((container) => containers.add(container));

      for (const container of containers) {
        if (observedContainers.has(container)) continue;
        observedContainers.add(container);
        observeContainer(container);
        enqueue(container);
      }

      if (containers.size > 0) {
        documentObserver?.disconnect();
        documentObserver = null;
      }
    }

    function isSliderMutationTarget(target) {
      return (
        target.matches?.(sliderLocalSelector) ||
        target.closest?.(sliderLocalSelector) !== null ||
        target.querySelector?.(`.${guardClass}`) !== null ||
        /(^|\s)slick(?:-|\s|$)/.test(target.getAttribute?.("class") || "")
      );
    }

    function isOwnedClassMutation(record) {
      if (record.attributeName !== "class") return false;

      const previousTokens = new Set(
        (record.oldValue || "").split(/\s+/).filter(Boolean),
      );
      const currentTokens = new Set(record.target.classList);
      return (
        !previousTokens.has(guardClass) &&
        currentTokens.has(guardClass) &&
        currentTokens.size === previousTokens.size + 1 &&
        [...previousTokens].every((token) => currentTokens.has(token))
      );
    }

    function observeContainer(container) {
      containerObserver?.observe(container, {
        attributeOldValue: true,
        attributeFilter: [
          "aria-hidden",
          "class",
          "data-ad-slot",
          "data-ad-zone",
          "data-slick",
          "data-sponsored",
          "data-src",
          "href",
          "id",
          "src",
        ],
        attributes: true,
        childList: true,
        subtree: true,
      });
    }

    function listen(target, type, listener, options) {
      target.addEventListener(type, listener, options);
      cleanups.push(() => target.removeEventListener(type, listener, options));
    }

    function enqueue(root) {
      if (stopped || !isQueryableRoot(root)) return;

      for (const queuedRoot of queuedRoots) {
        if (queuedRoot === root || queuedRoot.contains?.(root)) return;
        if (root.contains?.(queuedRoot)) queuedRoots.delete(queuedRoot);
      }

      if (queuedRoots.size >= maxQueuedRoots) {
        failClosed();
        return;
      }

      queuedRoots.add(root);
      scheduleDrain();
    }

    function scheduleDrain() {
      if (stopped || scheduledHandle !== null) return;

      if (typeof pageWindow.requestIdleCallback === "function") {
        scheduledWithIdleCallback = true;
        scheduledHandle = pageWindow.requestIdleCallback(drain, {
          timeout: 250,
        });
      } else {
        scheduledWithIdleCallback = false;
        scheduledHandle = pageWindow.setTimeout(() => drain(null), 0);
      }
    }

    function cancelScheduledDrain() {
      if (scheduledHandle === null) return;

      if (
        scheduledWithIdleCallback &&
        typeof pageWindow.cancelIdleCallback === "function"
      ) {
        pageWindow.cancelIdleCallback(scheduledHandle);
      } else {
        pageWindow.clearTimeout(scheduledHandle);
      }
      scheduledHandle = null;
    }

    function drain(deadline) {
      scheduledHandle = null;
      if (stopped) return;

      const startedAt = now(pageWindow);
      let processedRoots = 0;

      try {
        while (queuedRoots.size > 0 && processedRoots < maxRootsPerSlice) {
          const elapsed = now(pageWindow) - startedAt;
          const idleBudgetSpent =
            deadline && !deadline.didTimeout && deadline.timeRemaining() < 1;
          if (processedRoots > 0 && (elapsed >= maxSliceMs || idleBudgetSpent))
            break;

          const root = queuedRoots.values().next().value;
          queuedRoots.delete(root);
          processRoot(root);
          processedRoots += 1;
        }
      } catch {
        failClosed();
        return;
      }

      if (queuedRoots.size > 0) scheduleDrain();
    }

    function processRoot(root) {
      const sliders = collectSliders(root);
      if (
        sliders.size === 0 &&
        (root.matches?.(`.${guardClass}`) ||
          root.querySelector?.(`.${guardClass}`))
      ) {
        failClosed();
        return;
      }
      for (const slider of sliders) optimizeSlider(slider);
    }

    function optimizeSlider(slider) {
      const candidate = qualifySlider(slider, pageDocument);
      if (!candidate) {
        if (slider.querySelector(`.${guardClass}`)) failClosed();
        return;
      }

      const inlineSize = `${roundCssPixels(candidate.width)}px`;
      const blockSize = `${roundCssPixels(candidate.height)}px`;

      for (const slide of candidate.hiddenSlides) {
        if (guardedSlides.has(slide) || hasOwnedMutation(slide)) continue;

        journal.setStyleProperty(slide, inlineSizeProperty, inlineSize);
        journal.setStyleProperty(slide, blockSizeProperty, blockSize);
        journal.addClass(slide, guardClass);
        guardedSlides.add(slide);
      }
    }

    return { start, stop };
  }

  function collectSliders(root) {
    const sliders = new Set();

    if (root.nodeType === 1) {
      if (root.matches(sliderLocalSelector) && root.closest(containerSelector))
        sliders.add(root);
      const ancestor = root.closest(sliderLocalSelector);
      if (ancestor?.closest(containerSelector)) sliders.add(ancestor);
    }

    root.querySelectorAll?.(sliderLocalSelector).forEach((slider) => {
      if (slider.closest(containerSelector)) sliders.add(slider);
    });
    return sliders;
  }

  function qualifySlider(slider, pageDocument) {
    if (!slider.isConnected || !slider.matches(sliderLocalSelector))
      return null;
    if (!slider.closest(containerSelector)) return null;
    if (hasAdBoundary(slider, pageDocument)) return null;
    if (slider.matches("[hidden], [aria-hidden='true']")) return null;
    if (
      /adaptiveHeight\s*["']?\s*:\s*true/i.test(
        slider.getAttribute("data-slick") || "",
      )
    )
      return null;

    const slides = [...slider.querySelectorAll(slideSelector)].filter(
      (slide) => slide.closest(sliderLocalSelector) === slider,
    );
    if (slides.length < 2 || slides.length > maxSlidesPerSlider) return null;
    if (slides.some((slide) => slide.querySelector(unsafeSlideContentSelector)))
      return null;

    const boxes = slides.map((slide) => slide.getBoundingClientRect());
    if (boxes.some((box) => !isPositiveFiniteBox(box))) return null;

    const [{ width, height }] = boxes;
    if (
      boxes.some(
        (box) =>
          Math.abs(box.width - width) > 1 || Math.abs(box.height - height) > 1,
      )
    ) {
      return null;
    }

    const hiddenSlides = slides.filter(
      (slide) =>
        slide.getAttribute("aria-hidden") === "true" &&
        !slide.classList.contains("slick-active"),
    );
    const hasActiveSlide = slides.some(
      (slide) =>
        slide.getAttribute("aria-hidden") === "false" ||
        slide.classList.contains("slick-active"),
    );
    if (!hasActiveSlide || hiddenSlides.length === 0) return null;
    if (
      hiddenSlides.some((slide) => slide.contains(pageDocument.activeElement))
    )
      return null;

    return { hiddenSlides, height, width };
  }

  function hasAdBoundary(element, pageDocument) {
    for (
      let current = element;
      current && current !== pageDocument.documentElement;
      current = current.parentElement
    ) {
      const tokens = [
        current.id,
        current.getAttribute("class"),
        current.getAttribute("data-ad-slot"),
        current.getAttribute("data-ad-zone"),
        current.getAttribute("data-sponsored"),
      ]
        .filter(Boolean)
        .join(" ");
      if (adTokenPattern.test(tokens)) return true;
      if (
        current.hasAttribute("data-ad-slot") ||
        current.hasAttribute("data-ad-zone") ||
        current.hasAttribute("data-sponsored")
      )
        return true;
    }

    for (const descendant of element.querySelectorAll(
      "[id], [class], [data-ad-slot], [data-ad-zone], [data-sponsored]",
    )) {
      const tokens = [
        descendant.id,
        descendant.getAttribute("class"),
        descendant.getAttribute("data-ad-slot"),
        descendant.getAttribute("data-ad-zone"),
        descendant.getAttribute("data-sponsored"),
      ]
        .filter(Boolean)
        .join(" ");
      if (
        adTokenPattern.test(tokens) ||
        descendant.hasAttribute("data-ad-slot") ||
        descendant.hasAttribute("data-ad-zone") ||
        descendant.hasAttribute("data-sponsored")
      )
        return true;
    }

    for (const resource of element.querySelectorAll(
      "[href], [src], [data-src]",
    )) {
      const urls = [
        resource.getAttribute("href"),
        resource.getAttribute("src"),
        resource.getAttribute("data-src"),
      ]
        .filter(Boolean)
        .join(" ");
      if (adUrlPattern.test(urls)) return true;
    }

    return false;
  }

  function hasOwnedMutation(element) {
    return (
      element.classList.contains(guardClass) ||
      element.style.getPropertyValue(inlineSizeProperty) !== "" ||
      element.style.getPropertyValue(blockSizeProperty) !== ""
    );
  }

  function createMutationJournal(maxEntries) {
    const undoStack = [];
    let rolledBack = false;

    function record(undo) {
      if (undoStack.length >= maxEntries)
        throw new Error("mutation journal capacity exceeded");
      undoStack.push(undo);
    }

    function addClass(element, token) {
      if (element.classList.contains(token)) return;
      const hadClassAttribute = element.hasAttribute("class");

      record(() => {
        if (element.classList.contains(token)) element.classList.remove(token);
        if (!hadClassAttribute && element.getAttribute("class") === "")
          element.removeAttribute("class");
      });
      element.classList.add(token);
    }

    function setStyleProperty(element, property, value) {
      const hadStyleAttribute = element.hasAttribute("style");
      const previousValue = element.style.getPropertyValue(property);
      const previousPriority = element.style.getPropertyPriority(property);

      record(() => {
        if (
          element.style.getPropertyValue(property) !== value ||
          element.style.getPropertyPriority(property) !== ""
        )
          return;
        if (previousValue) {
          element.style.setProperty(property, previousValue, previousPriority);
        } else {
          element.style.removeProperty(property);
        }
        if (!hadStyleAttribute && element.getAttribute("style") === "")
          element.removeAttribute("style");
      });
      element.style.setProperty(property, value);
    }

    function rollback() {
      if (rolledBack) return;
      rolledBack = true;

      for (let index = undoStack.length - 1; index >= 0; index -= 1) {
        try {
          undoStack[index]();
        } catch {
          // Continue restoring independent extension-owned mutations.
        }
      }
      undoStack.length = 0;
    }

    return { addClass, rollback, setStyleProperty };
  }

  function supportsContainment(pageWindow) {
    return (
      pageWindow.CSS?.supports?.("content-visibility", "auto") === true &&
      pageWindow.CSS?.supports?.(
        "contain-intrinsic-size",
        "auto 1px auto 1px",
      ) === true
    );
  }

  function isQueryableRoot(root) {
    return root?.nodeType === 1 || root?.nodeType === 9;
  }

  function isPositiveFiniteBox(box) {
    return (
      Number.isFinite(box.width) &&
      Number.isFinite(box.height) &&
      box.width > 0 &&
      box.height > 0
    );
  }

  function roundCssPixels(value) {
    return Math.round(value * 100) / 100;
  }

  function now(pageWindow) {
    return pageWindow.performance?.now?.() ?? Date.now();
  }

  if (!Object.prototype.hasOwnProperty.call(globalThis, factoryName)) {
    Object.defineProperty(globalThis, factoryName, {
      configurable: true,
      value: createPreservingOptimizer,
    });
  }
})();
