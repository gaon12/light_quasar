(() => {
  "use strict";

  const root = document.documentElement;
  root.classList.add("qz-lite-enabled");
  const blankImage =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='9'%3E%3C/svg%3E";
  let lazyImageObserver = null;
  let nativeImageCount = 0;
  const optimizedOriginalImages = new WeakSet();
  const guardedOriginalElements = new WeakSet();

  const isHome =
    location.hostname.endsWith("quasarzone.com") &&
    (location.pathname === "/" || location.pathname === "");

  if (isHome) {
    installHomeRenderer();
  } else {
    installSoftOptimizer();
  }

  function installHomeRenderer() {
    let attempts = 0;
    const maxAttempts = 10;

    const tryRender = () => {
      if (document.body?.dataset.qzLiteRendered === "1") return;

      const model = collectHomeModel();
      attempts += 1;

      const hasTopAd = model.ads.some((ad) => ad.zone === "top");
      if ((model.items.length >= 8 && hasTopAd) || attempts >= maxAttempts) {
        renderHome(model);
        stopPageWork();
        return;
      }

      window.setTimeout(tryRender, attempts < 4 ? 700 : 1200);
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", tryRender, { once: true });
    } else {
      tryRender();
    }

    window.addEventListener("load", () => window.setTimeout(tryRender, 700), {
      once: true,
    });
  }

  function collectHomeModel() {
    const logo =
      firstVisibleImage(
        (img) =>
          /assets\/images\/.+\.svg/.test(img.src) && inRect(img, { yMax: 160 }),
      ) || null;

    const ads = collectAds();
    const shortcuts = collectShortcuts();
    const items = collectContentItems();
    const boardLinks = collectBoardLinks();

    return {
      logo: logo ? imageData(logo) : null,
      topText:
        firstVisibleLink((a) => inRect(a, { yMax: 32 }))?.textContent?.trim() ||
        "",
      ads,
      shortcuts,
      items,
      boardLinks,
    };
  }

  function collectAds() {
    const seen = new Set();
    const ads = [];

    for (const img of visibleImages()) {
      const link = img.closest("a");
      const href = toAbs(link?.getAttribute("href") || "");
      const src = toAbs(img.currentSrc || img.src);
      const rect = img.getBoundingClientRect();
      const adLike = /ads\.quasarzone|contentsfeed|RealMedia|Creatives/i.test(
        `${href} ${src}`,
      );

      if (!adLike || seen.has(src)) continue;
      seen.add(src);

      ads.push({
        href,
        src,
        alt: img.alt || "sponsor",
        zone: classifyAd(rect),
        rail: rect.x < window.innerWidth / 2 ? "left" : "right",
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    }

    return [
      ...ads.filter((ad) => ad.zone === "top").slice(0, 1),
      ...ads.filter((ad) => ad.zone === "side").slice(0, 2),
      ...ads.filter((ad) => ad.zone === "panel").slice(0, 2),
    ];
  }

  function classifyAd(rect) {
    if (rect.y < 160 && rect.width > 420) return "top";
    if (rect.x < 90 || rect.x > window.innerWidth - 90) return "side";
    return "panel";
  }

  function collectShortcuts() {
    const fallback = [
      ["인기", "/best/list/all"],
      ["전체", "/recent/list/all"],
      ["핫딜", "/bbs/qb_saleinfo"],
      ["조립/견적", "/bbs/qf_hwjoin"],
      ["CPU", "/bbs/qf_cmr"],
      ["그래픽카드", "/bbs/qf_vga"],
    ];

    const rows = [];
    const seen = new Set();

    for (const a of visibleLinks()) {
      const text = cleanText(a.textContent);
      if (!text || seen.has(text)) continue;
      if (!inRect(a, { yMin: 210, yMax: 310 })) continue;
      if (a.getBoundingClientRect().width < 55) continue;

      seen.add(text);
      rows.push({ text, href: toAbs(a.getAttribute("href") || "") });
      if (rows.length >= 6) break;
    }

    return rows.length >= 4
      ? rows
      : fallback.map(([text, href]) => ({ text, href: toAbs(href) }));
  }

  function collectContentItems() {
    const items = [];
    const seen = new Set();

    for (const a of visibleLinks()) {
      const href = toAbs(a.getAttribute("href") || "");
      if (!/\/bbs\/.+\/views\//.test(href) || seen.has(href)) continue;

      const img = a.querySelector("img");
      const text = cleanText(
        a.textContent || img?.closest("a")?.textContent || "",
      );
      if (!img || !text) continue;

      const rect = a.getBoundingClientRect();
      if (rect.y < 320 || rect.x < 80 || rect.x > 900) continue;

      seen.add(href);
      items.push({
        title: text,
        href,
        image: imageData(img),
      });

      if (items.length >= 36) break;
    }

    return items;
  }

  function collectBoardLinks() {
    const links = [];
    const seen = new Set();

    for (const a of visibleLinks()) {
      const href = toAbs(a.getAttribute("href") || "");
      const text = cleanText(a.textContent);
      const rect = a.getBoundingClientRect();

      if (!text || seen.has(`${text}:${href}`)) continue;
      if (!/\/bbs\/|\/best\/|\/recent\//.test(href)) continue;
      if (rect.y < 700 && rect.x < 850) continue;
      if (text.length > 80 || text.length < 3) continue;

      seen.add(`${text}:${href}`);
      links.push({ text, href });
      if (links.length >= 12) break;
    }

    return links;
  }

  function renderHome(model) {
    const body = document.body || document.createElement("body");
    body.dataset.qzLiteRendered = "1";
    body.replaceChildren();
    pruneHead();
    document.title = "퀘이사존 QUASARZONE - Light";

    const shell = el("div", "qzl-shell");
    const topLine = el("div", "qzl-topline");
    topLine.textContent = model.topText || "퀘이사존 QUASARZONE";

    const header = el("header", "qzl-header");
    header.append(
      link("/", "qzl-menu", "\u2630"),
      mediaLink(
        model.logo?.href || "/",
        model.logo?.src,
        "QUASARZONE",
        "qzl-logo",
        { eager: true },
      ),
    );

    const topAd = model.ads.find((ad) => ad.zone === "top");
    if (topAd)
      header.append(
        mediaLink(topAd.href, topAd.src, topAd.alt, "qzl-top-ad", {
          eager: true,
        }),
      );

    header.append(link("/notifications", "qzl-bell", "\u25CB"));

    const nav = el("nav", "qzl-nav");
    [
      ["인기/전체", "/best/list/all"],
      ["이벤트/특가", "/bbs/qe_sale"],
      ["공식콘텐츠", "/bbs/qc_qsz"],
      ["성능비교", "/bbs/qc_bench"],
      ["뉴스/정보", "/bbs/qn_hardware"],
      ["질문/토론", "/bbs/qf_cmr"],
      ["커뮤니티", "/bbs/qb_free"],
      ["핫딜/장터", "/bbs/qb_saleinfo"],
      ["라이브방송", "/bbs/qsz_live"],
    ].forEach(([text, href]) => nav.append(link(href, "", text)));

    const recent = el("section", "qzl-recent");
    recent.append(
      textEl("strong", "최근 방문"),
      textEl("span", "\u2039"),
      textEl("span", "\u203A"),
    );

    const tools = el("section", "qzl-tools");
    tools.append(renderSearch());
    model.shortcuts.forEach((item) =>
      tools.append(link(item.href, "qzl-chip", item.text)),
    );

    const layout = el("main", "qzl-layout");
    const content = el("section", "qzl-content");
    const contentHeader = el("div", "qzl-section-head");
    contentHeader.append(
      textEl("h1", "콘텐츠"),
      ...["최신", "인기", "벤치", "기획", "리포트", "라방"].map((text) =>
        textEl("span", text),
      ),
    );

    const lead = el("div", "qzl-lead");
    const grid = el("div", "qzl-grid");
    model.items.slice(0, 4).forEach((item) => grid.append(renderCard(item)));

    const headlines = el("div", "qzl-headlines");
    model.items
      .slice(4, 8)
      .forEach((item) => headlines.append(renderRow(item)));
    lead.append(grid, headlines);

    const deferred = el("section", "qzl-deferred");
    content.append(contentHeader, lead, deferred);

    const aside = el("aside", "qzl-aside");
    aside.append(renderLoginBox(model.logo));
    aside.append(renderQuickActions());
    const panelAds = model.ads.filter((ad) => ad.zone === "panel");
    const fallbackPanelAds =
      panelAds.length > 0
        ? panelAds
        : model.ads.filter((ad) => ad.zone === "side").slice(-1);
    fallbackPanelAds.slice(0, 1).forEach((ad) => {
      aside.append(mediaLink(ad.href, ad.src, ad.alt, "qzl-panel-ad"));
    });
    aside.append(renderBoard(model.boardLinks));

    layout.append(content, aside);

    const footer = el("footer", "qzl-footer");

    const rails = renderSideRails(model.ads.filter((ad) => ad.zone === "side"));

    shell.append(topLine, header, nav, recent, tools, layout, footer, rails);
    body.append(shell);
    installDeferredSections(deferred, model.items.slice(8));
    installCostGuards(shell);
    footer.textContent = `Light DOM: ${document.querySelectorAll("*").length} nodes after render`;
    cleanupForeignEmbeds();
    window.setTimeout(cleanupForeignEmbeds, 300);
    window.setTimeout(cleanupForeignEmbeds, 1500);
    watchForeignEmbeds();
  }

  function renderCard(item) {
    const card = link(item.href, "qzl-card");
    card.append(
      image(item.image.src, item.image.alt || item.title),
      textEl("strong", item.title),
    );
    return card;
  }

  function renderRow(item) {
    const row = link(item.href, "qzl-row");
    row.append(
      image(item.image.src, item.image.alt || item.title),
      textEl("span", item.title),
    );
    return row;
  }

  function renderSearch() {
    const label = el("label", "qzl-search");
    const input = document.createElement("input");
    input.type = "search";
    input.placeholder = "검색어를 입력해주세요.";
    input.autocomplete = "off";
    label.append(textEl("span", "\u2315"), input);
    return label;
  }

  function installDeferredSections(host, items) {
    const titles = ["게임", "데스크 셋업", "핫딜", "커뮤니티", "뉴스"];
    const groups = [];

    for (
      let index = 0;
      index < items.length && groups.length < titles.length;
      index += 4
    ) {
      const slot = el("section", "qzl-lazy-slot");
      host.append(slot);
      groups.push({
        slot,
        title: titles[groups.length],
        items: items.slice(index, index + 4),
        rendered: false,
      });
    }

    const render = (group) => {
      if (group.rendered || group.items.length === 0) return;
      group.rendered = true;
      group.slot.replaceChildren(
        textEl("h2", group.title),
        renderDeferredGrid(group.items),
      );
    };

    const clear = (group) => {
      if (!group.rendered) return;
      group.rendered = false;
      group.slot.replaceChildren();
    };

    const syncGroup = (group) => {
      const rect = group.slot.getBoundingClientRect();
      const nearViewport =
        rect.top < window.innerHeight + 240 && rect.bottom > -240;

      if (nearViewport) {
        render(group);
      } else {
        clear(group);
      }
    };

    const syncAll = () => groups.forEach(syncGroup);

    if ("IntersectionObserver" in window) {
      const groupBySlot = new Map(groups.map((group) => [group.slot, group]));
      const observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            const group = groupBySlot.get(entry.target);
            if (group) syncGroup(group);
          });
        },
        { rootMargin: "240px 0px" },
      );
      groups.forEach((group) => observer.observe(group.slot));
    }

    let scheduled = false;
    const scheduleSync = () => {
      if (scheduled) return;
      scheduled = true;
      window.requestAnimationFrame(() => {
        scheduled = false;
        syncAll();
      });
    };

    window.addEventListener("scroll", scheduleSync, { passive: true });
    window.addEventListener("resize", scheduleSync, { passive: true });
    window.setTimeout(syncAll, 0);
    window.setTimeout(syncAll, 600);
  }

  function installCostGuards(shell) {
    shell
      .querySelectorAll(
        ".qzl-card, .qzl-row, .qzl-box, .qzl-panel-ad, .qzl-lazy-slot",
      )
      .forEach((element) => {
        element.classList.add("qzl-cost-guard");
      });
  }

  function renderDeferredGrid(items) {
    const grid = el("div", "qzl-lazy-grid");
    items.forEach((item) => grid.append(renderCard(item)));
    return grid;
  }

  function renderLoginBox(logo) {
    const box = el("section", "qzl-box");
    box.append(
      textEl("strong", "퀘이사존"),
      renderLoginButton(logo),
      renderAccountLinks(),
    );
    return box;
  }

  function renderLoginButton(logo) {
    const button = link("/login", "qzl-login", "");
    if (logo?.src) {
      button.append(image(logo.src, "QUASARZONE", { eager: true }));
    }
    button.append(textEl("span", "로그인"));
    return button;
  }

  function renderAccountLinks() {
    const row = el("div", "qzl-account-links");
    row.append(
      link("/member/find", "", "아이디/비밀번호 찾기"),
      link("/register", "", "회원가입"),
    );
    return row;
  }

  function renderQuickActions() {
    const row = el("section", "qzl-actions");
    row.append(
      link("/attendance", "qzl-action", "출석체크"),
      link("/bbs/qf_cmr", "qzl-action qzl-action-hot", "질문하기"),
    );
    return row;
  }

  function renderBoard(items) {
    const box = el("section", "qzl-box qzl-board");
    box.append(textEl("strong", "오늘의 베스트"));

    const list = el("ol", "");
    items.slice(0, 8).forEach((item) => {
      const li = document.createElement("li");
      li.append(link(item.href, "", item.text));
      list.append(li);
    });
    box.append(list);
    return box;
  }

  function renderSideRails(ads) {
    const rails = el("div", "qzl-rails");
    const left = ads.find((ad) => ad.rail === "left");
    const right =
      ads.find((ad) => ad.rail === "right") || ads.find((ad) => ad !== left);

    if (left)
      rails.append(
        mediaLink(left.href, left.src, left.alt, "qzl-rail qzl-rail-left"),
      );
    if (right)
      rails.append(
        mediaLink(right.href, right.src, right.alt, "qzl-rail qzl-rail-right"),
      );

    return rails;
  }

  function installSoftOptimizer() {
    root.classList.add("qzl-native-lite");
    const pageKind = getPageKind();
    let scheduled = false;
    const pendingScopes = new Set();

    const process = (scope = document) => {
      optimizeOriginalMedia(scope, pageKind);
      installOriginalCostGuards(scope);
    };

    const scheduleProcess = (scope) => {
      if (scope?.nodeType === Node.ELEMENT_NODE) pendingScopes.add(scope);
      if (scheduled) return;
      scheduled = true;
      const run = () => {
        scheduled = false;
        const scopes = [...pendingScopes];
        pendingScopes.clear();

        if (scopes.length === 0 || scopes.length > 40) {
          process();
        } else {
          scopes.forEach((pendingScope) => process(pendingScope));
        }
      };

      if ("requestIdleCallback" in window) {
        window.requestIdleCallback(run, { timeout: 700 });
      } else {
        window.setTimeout(run, 160);
      }
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => process(), {
        once: true,
      });
    } else {
      process();
    }

    window.addEventListener(
      "load",
      () => {
        process();
      },
      { once: true },
    );

    if (pageKind !== "view" && "MutationObserver" in window) {
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          record.addedNodes.forEach((node) => {
            if (node.nodeType === Node.ELEMENT_NODE) scheduleProcess(node);
          });
        }
      });
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
    }
  }

  function getPageKind() {
    if (/\/views\//.test(location.pathname)) return "view";
    if (/^\/bbs\//.test(location.pathname)) return "list";
    return "other";
  }

  function forEachElement(scope, selector, callback) {
    if (!scope?.querySelectorAll) return;
    if (scope.nodeType === Node.ELEMENT_NODE && scope.matches(selector))
      callback(scope);
    scope.querySelectorAll(selector).forEach(callback);
  }

  function optimizeOriginalMedia(scope = document, pageKind = "other") {
    forEachElement(scope, "img", (img) => {
      if (img.closest(".qzl-shell") || optimizedOriginalImages.has(img)) return;

      optimizedOriginalImages.add(img);
      img.decoding = "async";
      nativeImageCount += 1;

      img.loading = "lazy";
      if (nativeImageCount <= 8) img.fetchPriority = "high";
      if (pageKind === "view" && nativeImageCount > 12)
        img.fetchPriority = "low";
    });

    forEachElement(scope, "iframe", (frame) => {
      if (frame.closest(".qzl-shell")) return;
      frame.loading = "lazy";
      frame.classList.add("qzl-native-cost-guard");
    });

    forEachElement(scope, "video", (video) => {
      if (video.closest(".qzl-shell")) return;
      video.preload = "metadata";
      video.classList.add("qzl-native-cost-guard");
    });
  }

  function installOriginalCostGuards(scope = document) {
    forEachElement(
      scope,
      [
        ".list-wrap",
        ".list-wrap > ul > li",
        ".reply-list",
        ".reply-list-inner",
        ".board-info-wrap",
        ".right-cont",
        ".content-board-area",
        ".view-content",
        ".se-main-container",
        "table.__se_tbl",
        ".banner-wrapper",
      ].join(","),
      (element) => {
        if (
          element.closest(".qzl-shell") ||
          guardedOriginalElements.has(element)
        )
          return;

        const rect = element.getBoundingClientRect();
        const isLarge = rect.height >= 120 || element.children.length >= 4;
        const isOffscreen =
          rect.top > window.innerHeight + 240 || rect.bottom < -160;
        if (!isLarge || !isOffscreen) return;

        guardedOriginalElements.add(element);
        element.classList.add("qzl-native-cost-guard");
      },
    );
  }

  function stopPageWork() {
    const script = document.createElement("script");
    script.textContent = `
      (() => {
        for (let id = 1; id < 10000; id += 1) {
          clearTimeout(id);
          clearInterval(id);
          cancelAnimationFrame(id);
        }
      })();
    `;
    document.documentElement.append(script);
    script.remove();
  }

  function pruneHead() {
    document.head
      ?.querySelectorAll("script, style, link, meta")
      .forEach((node) => {
        node.remove();
      });
    cleanupForeignEmbeds();
  }

  function cleanupForeignEmbeds() {
    document
      .querySelectorAll("iframe, object, embed, script, style, link, meta")
      .forEach((node) => {
        if (!node.closest(".qzl-shell")) node.remove();
      });
  }

  function watchForeignEmbeds() {
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (
            node.matches("iframe, object, embed, script, style, link, meta") &&
            !node.closest(".qzl-shell")
          ) {
            node.remove();
            continue;
          }
          node
            .querySelectorAll?.(
              "iframe, object, embed, script, style, link, meta",
            )
            .forEach((embed) => {
              if (!embed.closest(".qzl-shell")) embed.remove();
            });
        }
      }
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    window.setTimeout(() => observer.disconnect(), 10000);
  }

  function visibleImages() {
    return [...document.images].filter(isVisible);
  }

  function visibleLinks() {
    return [...document.links].filter(isVisible);
  }

  function firstVisibleImage(predicate) {
    return visibleImages().find(predicate);
  }

  function firstVisibleLink(predicate) {
    return visibleLinks().find(predicate);
  }

  function isVisible(element) {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return (
      rect.width > 18 &&
      rect.height > 12 &&
      style.display !== "none" &&
      style.visibility !== "hidden"
    );
  }

  function inRect(element, bounds) {
    const rect = element.getBoundingClientRect();
    return (
      (bounds.xMin === undefined || rect.x >= bounds.xMin) &&
      (bounds.xMax === undefined || rect.x <= bounds.xMax) &&
      (bounds.yMin === undefined || rect.y >= bounds.yMin) &&
      (bounds.yMax === undefined || rect.y <= bounds.yMax)
    );
  }

  function imageData(img) {
    return {
      src: toAbs(img.currentSrc || img.src),
      alt: img.alt || "",
      href: toAbs(img.closest("a")?.getAttribute("href") || "/"),
    };
  }

  function cleanText(text) {
    return String(text || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function toAbs(url) {
    try {
      return new URL(url || "/", location.href).href;
    } catch {
      return "/";
    }
  }

  function el(tag, className) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    return element;
  }

  function textEl(tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  }

  function link(href, className, text) {
    const anchor = el("a", className);
    anchor.href = toAbs(href);
    anchor.textContent = text || "";
    return anchor;
  }

  function image(src, alt, options = {}) {
    const img = document.createElement("img");
    img.alt = alt || "";
    img.decoding = "async";
    img.className = "qzl-lazy-img qzl-skeleton";

    if (options.eager) {
      img.src = src;
      img.loading = "eager";
      img.fetchPriority = "high";
      img.addEventListener("load", () => img.classList.add("qzl-loaded"), {
        once: true,
      });
      return img;
    }

    img.src = blankImage;
    img.dataset.src = src;
    img.loading = "lazy";
    img.fetchPriority = "low";
    observeLazyImage(img);
    return img;
  }

  function observeLazyImage(img) {
    const load = () => {
      const src = img.dataset.src;
      if (!src) return;
      img.addEventListener("load", () => img.classList.add("qzl-loaded"), {
        once: true,
      });
      img.addEventListener("error", () => img.classList.add("qzl-error"), {
        once: true,
      });
      img.src = src;
      img.removeAttribute("data-src");
    };

    if (!("IntersectionObserver" in window)) {
      load();
      return;
    }

    getLazyImageObserver().observe(img);
  }

  function getLazyImageObserver() {
    if (lazyImageObserver) return lazyImageObserver;

    lazyImageObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const img = entry.target;
          lazyImageObserver.unobserve(img);
          const src = img.dataset.src;
          if (!src) continue;
          img.addEventListener("load", () => img.classList.add("qzl-loaded"), {
            once: true,
          });
          img.addEventListener("error", () => img.classList.add("qzl-error"), {
            once: true,
          });
          img.src = src;
          img.removeAttribute("data-src");
        }
      },
      { rootMargin: "420px 0px" },
    );

    return lazyImageObserver;
  }

  function mediaLink(href, src, alt, className, options = {}) {
    const anchor = link(href || "/", className, "");
    if (src) anchor.append(image(src, alt, options));
    return anchor;
  }
})();
