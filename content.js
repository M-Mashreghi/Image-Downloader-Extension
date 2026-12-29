// Image Collector - content script.
// While the collector is ON, finds every image on the page (img, srcset,
// <picture>, CSS backgrounds, video posters, SVG <image>, lazy-load attributes)
// and keeps watching the page for new ones as you scroll.
(() => {
  if (window.__imageCollectorLoaded) return;
  window.__imageCollectorLoaded = true;

  let enabled = false;
  let observer = null;
  let pending = new Set();
  let reported = new Set();
  let flushTimer = null;
  let scanTimer = null;
  const names = new Map();      // url -> file name (from aria-labelledby)
  const blobDone = new Set();   // blob: URLs already captured
  const captured = new Map();   // page names (caption12…) already stored -> height of the picture (0: not known)
  const book = () => (typeof ICReader !== "undefined" ? ICReader.book() : null);   // a HathiTrust book (reader.js)
  // False when the extension was updated or reloaded: this copy can't reach it any more.
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; } };

  // File name for an image, e.g. aria-labelledby="caption492" -> "caption492".
  function nameFor(el) {
    const v = (el.getAttribute("aria-labelledby") || "").trim().split(/\s+/)[0];
    return v ? v.replace(/[^\w.-]+/g, "_").slice(0, 100) : "";
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }

  // Fallback when the blob: URL was already revoked: copy the shown image.
  function canvasBlob(img) {
    return new Promise((resolve) => {
      try {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        if (!c.width || !c.height) return resolve(null);
        c.getContext("2d").drawImage(img, 0, 0);
        c.toBlob((b) => resolve(b), "image/png");
      } catch { resolve(null); }
    });
  }

  // Ask the page-side hook (page-hook.js) for the bytes behind a blob: URL.
  const waiting = new Map();
  let reqId = 0;
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.__imageCollector !== "blob") return;
    const cb = waiting.get(d.id);
    if (cb) { waiting.delete(d.id); cb(d); }
  });
  function askPage(url, src) {
    return new Promise((resolve) => {
      const id = ++reqId;
      const t = setTimeout(() => { waiting.delete(id); resolve(null); }, 8000);
      waiting.set(id, (d) => { clearTimeout(t); resolve(d.ok ? d : null); });
      window.postMessage({ __imageCollector: "get", id, url, src }, "*");
    });
  }

  // A page picture the HathiTrust reader downloaded: store it as captionN right away,
  // whether or not the reader ever shows it.
  const busy = new Set();
  async function capturePage(src) {
    if (!enabled || !book() || !book().open) return;
    const q = new URL(src).searchParams, name = "caption" + q.get("seq"), h = +q.get("height") || 0;
    if (!/^caption\d+$/.test(name) || (captured.has(name) && captured.get(name) >= h) || busy.has(src)) return;
    busy.add(src);
    try {
      const d = await askPage("", src);
      if (d) await store(new Blob([d.buf], { type: d.type }), name, src);
    } finally { busy.delete(src); }
  }
  async function store(blob, name, source) {
    if (!alive()) return false;
    const r = await chrome.runtime.sendMessage({ type: "foundBlob", dataUrl: await blobToDataUrl(blob), name, source, page: location.href }).catch(() => null);
    // Only count it as saved when the collector confirms; otherwise allow another try.
    if (!r || !r.ok) return false;
    const h = +((source || "").match(/[?&]height=(\d+)/) || [])[1] || 0;
    if (name) captured.set(name, h);
    if (book() && /^caption\d+$/.test(name)) ICReader.got(+name.slice(7), h);
    return true;
  }

  // Save the image behind a blob: URL (the page's own copy), named after its label.
  async function captureUrl(u, name, img, force) {
    if (!enabled || !u || (blobDone.has(u) && !force)) return false;
    if (!force && /^caption\d+$/.test(name) && book() && (captured.has(name) || ICReader.has(+name.slice(7)))) return true;   // this page is here already
    blobDone.add(u);
    let blob = null, source = "";
    const fromPage = await askPage(u);                        // 1) the original file, kept by page-hook.js
    if (fromPage) { blob = new Blob([fromPage.buf], { type: fromPage.type }); source = fromPage.src || ""; }
    if (!blob || !blob.size) {                                 // 2) read the blob: URL directly
      try { const r = await fetch(u); if (r.ok) blob = await r.blob(); } catch {}
    }
    if ((!blob || !blob.size) && img) {                          // 3) copy the picture on screen
      if (!(img.complete && img.naturalWidth)) await new Promise((r) => { img.addEventListener("load", r, { once: true }); setTimeout(r, 5000); });
      blob = await canvasBlob(img);
    }
    if (!blob || !blob.size) { blobDone.delete(u); return false; }
    if (await store(blob, name, source)) return true;
    blobDone.delete(u);
    return false;
  }

  // The page hook reports blob: images the instant they are put on screen.
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (e.source !== window || !d) return;
    if (d.__imageCollector === "page") { capturePage(String(d.src)).catch(() => {}); return; }
    if (d.__imageCollector !== "shown") return;
    const label = String(d.label || "").trim().split(/\s+/)[0];
    // Pass the <img> too, so a copy of the picture on screen can be used if the file can't be read.
    let img = null;
    try { img = [...document.querySelectorAll("img")].find((i) => i.src === d.url) || null; } catch {}
    captureUrl(d.url, label ? label.replace(/[^\w.-]+/g, "_").slice(0, 100) : "", img);
  });

  // blob: images found while scanning the page.
  function captureBlob(img) {
    const u = img.currentSrc || img.src;
    if (!enabled || !u || !u.startsWith("blob:") || blobDone.has(u)) return;
    const name = nameFor(img);
    if (img.complete && img.naturalWidth) captureUrl(u, name, img);
    else {
      const go = () => captureUrl(u, name, img);
      img.addEventListener("load", go, { once: true });
      img.addEventListener("error", go, { once: true });
    }
  }

  const LAZY_ATTRS = ["data-src", "data-original", "data-lazy-src", "data-lazy", "data-url",
    "data-hi-res-src", "data-full", "data-large", "data-zoom-image", "data-srcset", "data-lazy-srcset"];

  function abs(u) {
    if (!u) return null;
    u = u.trim();
    if (!u || u.startsWith("blob:") || u.startsWith("javascript:")) return null;
    try { return new URL(u, document.baseURI).href; } catch { return null; }
  }

  function add(u, name) {
    const a = abs(u);
    if (!a || reported.has(a)) return;
    if (!/^(https?:|data:image\/)/i.test(a)) return;
    if (name) names.set(a, name);
    pending.add(a);
    if (!flushTimer) flushTimer = setTimeout(flush, 250);
  }

  function flush() {
    flushTimer = null;
    if (!pending.size || !enabled) { pending.clear(); return; }
    const urls = [...pending].map((u) => (names.has(u) ? { url: u, name: names.get(u) } : u));
    pending.clear();
    if (!alive()) return stop();
    urls.forEach((u) => { reported.add(u.url || u); if (u.name) captured.set(u.name, 0); });
    chrome.runtime.sendMessage({ type: "found", urls, page: location.href }).catch(() => {});
  }

  // Pick every candidate from a srcset ("a.jpg 1x, b.jpg 2x").
  function addSrcset(s) {
    if (!s) return;
    s.split(/,\s+(?=\S)/).forEach((part) => add(part.trim().split(/\s+/)[0]));
  }

  function addCssUrls(value) {
    if (!value || value === "none" || !value.includes("url(")) return;
    const re = /url\(\s*(['"]?)(.*?)\1\s*\)/g;
    let m;
    while ((m = re.exec(value))) add(m[2]);
  }

  function scanElement(el) {
    if (!(el instanceof Element)) return;
    const tag = el.tagName;
    if (tag === "IMG") {
      const src = el.currentSrc || el.src;
      if (src && src.startsWith("blob:")) captureBlob(el);
      else add(src, src && src.startsWith("data:") ? "" : nameFor(el));
      addSrcset(el.getAttribute("srcset"));
    } else if (tag === "SOURCE" && el.parentElement && el.parentElement.tagName === "PICTURE") {
      addSrcset(el.getAttribute("srcset"));
    } else if (tag === "VIDEO") {
      add(el.getAttribute("poster"));
    } else if (tag === "INPUT" && el.type === "image") {
      add(el.src);
    } else if (tag === "image" || tag === "IMAGE") { // SVG <image>
      add(el.getAttribute("href") || el.getAttribute("xlink:href"));
    }
    for (const a of LAZY_ATTRS) {
      const v = el.getAttribute(a);
      if (v) (a.includes("srcset") ? addSrcset(v) : add(v));
    }
    const inline = el.getAttribute("style");
    if (inline && inline.includes("url(")) addCssUrls(inline);
  }

  function scanComputed(el) {
    try {
      const cs = getComputedStyle(el);
      addCssUrls(cs.backgroundImage);
      addCssUrls(cs.listStyleImage);
      addCssUrls(cs.borderImageSource);
      addCssUrls(getComputedStyle(el, "::before").backgroundImage);
      addCssUrls(getComputedStyle(el, "::after").backgroundImage);
    } catch {}
  }

  const PICTURES = "img, source, image, video, input[type=image]";
  // Full page scan, done in small chunks so the page stays responsive.
  function fullScan() {
    if (!enabled) return;
    const light = !!book();                      // a book of 2,800 pages is a huge page: look only at its pictures
    const all = document.querySelectorAll(light ? PICTURES : "*");
    let i = 0;
    const step = (deadline) => {
      if (!enabled) return;
      const end = performance.now() + 12;
      while (i < all.length && performance.now() < end) {
        const el = all[i++];
        scanElement(el);
        if (!light) scanComputed(el);
      }
      if (i < all.length) schedule(step);
    };
    schedule(step);
  }

  function schedule(fn) {
    if ("requestIdleCallback" in window) requestIdleCallback(fn, { timeout: 500 });
    else setTimeout(fn, 16);
  }

  // The searchable text HathiTrust lays over each page: thousands of words, never a picture.
  const TEXT = ".ocr_page, .ocrx_block, .ocr_par, .ocr_line, .ocrx_word";
  function scanSubtree(node) {
    if (!(node instanceof Element) || node.matches(TEXT)) return;
    if (book()) { scanElement(node); node.querySelectorAll(PICTURES).forEach(scanElement); return; }
    scanElement(node);
    scanComputed(node);
    const kids = node.querySelectorAll("*");
    for (let k = 0; k < kids.length && k < 3000; k++) { scanElement(kids[k]); scanComputed(kids[k]); }
  }

  function debouncedScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(fullScan, 1500);
  }

  function onScroll() { if (enabled) debouncedScan(); }

  function start() {
    if (observer) return;
    fullScan();
    observer = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === "childList") m.addedNodes.forEach(scanSubtree);
        else if (m.type === "attributes") { scanElement(m.target); if (m.attributeName !== "src" && !book()) scanComputed(m.target); }
      }
    });
    observer.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["src", "srcset", "style", "class", "poster", "href", ...LAZY_ATTRS]
    });
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("load", fullScan);
  }

  function stop() {
    if (observer) observer.disconnect();
    observer = null;
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("load", fullScan);
    clearTimeout(scanTimer);
  }

  function setEnabled(on) {
    const was = enabled;
    enabled = !!on;
    if (enabled) {
      reported.clear(); blobDone.clear(); captured.clear(); start();
      if (!was && book()) window.postMessage({ __imageCollector: "hello" }, "*");   // pages the reader loaded before we were here
    } else stop();
  }

  // ---- Auto-scroll (top frame only): slowly scrolls the page so lazy images load ----
  // pixels per second
  const SPEEDS = { veryslow: 60, slow: 120, slownormal: 200, normal: 300, normalfast: 480, fast: 700, dynamic: 200 };
  const SPEED_LABEL = { veryslow: "very slow", slow: "slow", slownormal: "slow–normal", normal: "normal",
    normalfast: "normal–fast", fast: "fast", dynamic: "dynamic" };
  let auto = null;   // { timer, target, speed, lastPos, stuckSince, badge }

  function scrollTargets() {
    const list = [];
    const root = document.scrollingElement || document.documentElement;
    if (root.scrollHeight > root.clientHeight + 50) list.push(root);
    for (const el of document.querySelectorAll("body *")) {
      if (el.scrollHeight <= el.clientHeight + 50 || el.clientHeight < 150) continue;
      const oy = getComputedStyle(el).overflowY;
      if (oy === "auto" || oy === "scroll" || oy === "overlay") list.push(el);
    }
    // The biggest visible scroll area is usually the reader / main content.
    const area = (el) => (el === root ? innerWidth * innerHeight : el.clientWidth * el.clientHeight);
    return list.sort((a, b) => area(b) - area(a));
  }

  function posOf(el) { return el.scrollTop; }

  function makeBadge(speed) {
    const b = document.createElement("div");
    b.textContent = "⬇ Auto-scrolling (" + speed + ") – click or press Esc to stop";
    Object.assign(b.style, {
      position: "fixed", right: "16px", bottom: "16px", zIndex: 2147483647, padding: "8px 12px",
      background: "#2563eb", color: "#fff", font: "600 13px system-ui, sans-serif", borderRadius: "8px",
      boxShadow: "0 2px 10px rgba(0,0,0,.3)", cursor: "pointer"
    });
    b.addEventListener("click", stopByYou);
    (document.body || document.documentElement).appendChild(b);
    return b;
  }

  function onKey(e) { if (e.key === "Escape") stopByYou(); }
  function stopByYou() {
    const batch = auto && auto.kind === "batch";
    stopAuto("Stopped");
    if (batch && alive()) chrome.runtime.sendMessage({ type: "stoppedByYou" }).catch(() => {});   // the crawl pauses too
  }

  function startAuto(speedName, zipName, forceFinish, kind) {
    if (auto && kind === "batch" && auto.kind === kind) return { ok: true, already: true };
    stopAuto();
    const targets = scrollTargets();
    if (!targets.length) return { ok: false, error: "Nothing to scroll on this page." };
    const speed = SPEEDS[speedName] || SPEEDS.normal;
    auto = { targets, i: 0, speedName, step: speed / 10, lastPos: -1, stuckSince: Date.now(), carry: 0, finish: false, zipName: zipName || "", kind: kind || "manual",
      dynamic: speedName === "dynamic", phaseEnd: 0, paused: false, siteWait: false, dyn: null };
    chrome.storage.local.get({ dynamicCfg: null }).then((st) => { if (auto && st.dynamicCfg) auto.dyn = st.dynamicCfg; });
    if (forceFinish) auto.finish = true;   // batch crawl always downloads at the end
    else chrome.storage.local.get({ autoFinish: false }).then((st) => { if (auto) auto.finish = st.autoFinish; });
    auto.badge = makeBadge(speedName);
    addEventListener("keydown", onKey, true);
    // Book readers (e.g. HathiTrust) often open at the first text page, not the cover.
    // Jump to the very top first, give the first pages time to load, then scroll down.
    for (const t of targets) t.scrollTop = 0;
    auto.badge.textContent = "⬆ Going to the first page…";
    const me = auto;
    setTimeout(async () => {
      if (auto !== me) return;
      for (const t of targets) t.scrollTop = 0;
      await skipSaved(me);
      if (auto !== me) return;
      me.badge.textContent = "⬇ Auto-scrolling (" + (SPEED_LABEL[speedName] || speedName) + ") – click or press Esc to stop";
      me.stuckSince = Date.now();
      me.timer = setInterval(tick, 100);
    }, 3000);
    return { ok: true };
  }

  // Pages at the start that are stored already (from before a stop or a reload): begin after them.
  async function skipSaved(me) {
    const b = book();
    if (!b) return;
    const r = await chrome.runtime.sendMessage({ type: "havePages", id: b.key, height: 0 }).catch(() => null);
    const have = new Set((r && r.pages) || []);
    for (const n of have) if (!captured.has("caption" + n)) captured.set("caption" + n, 0);
    let n = 1;
    while (have.has(n)) n++;
    const el = n > 3 && document.querySelector(`.page[data-seq="${n}"]`), t = me.targets[0];
    if (el) t.scrollTop += el.getBoundingClientRect().top - (t === document.scrollingElement ? 0 : t.getBoundingClientRect().top);
  }

  // "Dynamic": keep changing the pace – a few seconds at one speed (between slow
  // and normal), now and then a short stop – instead of one fixed speed.
  const DYN_DEFAULT = { min: 100, max: 330, runMin: 3, runMax: 9, stopPct: 20, stopMin: 1, stopMax: 3.5 };
  const rnd = (a, b) => a + Math.random() * Math.max(0, b - a);
  function nextPhase(now) {
    const c = { ...DYN_DEFAULT, ...(auto.dyn || {}) };
    if (Math.random() * 100 < c.stopPct) {
      auto.paused = true;
      auto.phaseEnd = now + rnd(c.stopMin, c.stopMax) * 1000;
    } else {
      auto.paused = false;
      auto.step = rnd(c.min, c.max) / 10;
      auto.phaseEnd = now + rnd(c.runMin, c.runMax) * 1000;
    }
  }

  // How many pages the book has. HathiTrust writes it into the page
  // (HT.params.totalSeq = 842); otherwise use the highest "captionN" on the page.
  function htTotal() {
    for (const sc of document.scripts) {
      const m = (sc.textContent || "").match(/HT\.params\.totalSeq\s*=\s*(\d+)/);
      if (m) return +m[1];
    }
    return 0;
  }
  function totalPages() {
    const t = htTotal();
    if (t) return t;
    let max = 0;
    for (const el of document.querySelectorAll('[aria-labelledby^="caption"]')) {
      const m = el.getAttribute("aria-labelledby").match(/^caption(\d+)$/);
      if (m) max = Math.max(max, +m[1]);
    }
    return max;
  }

  // The site is showing a "checking your browser" / rate-limit page: don't push on, just wait.
  const HUMAN_CHECK = /just a moment|attention required|checking your browser|verify you are human|security verification/i;
  const SITE_CHECK = new RegExp(HUMAN_CHECK.source + "|too many requests|rate limit", "i");
  function siteIsChecking() {
    if (book()) return false;
    if (SITE_CHECK.test(document.title)) return true;
    // Such a page is small. (Reading the text of a whole book here would be slow.)
    if (!document.body || document.getElementsByTagName("*").length > 1500) return false;
    const text = document.body.innerText;
    return text.length < 3000 && SITE_CHECK.test(text);
  }

  function tick() {
    if (!auto) return;
    const now = Date.now();
    if (!alive()) { stopAuto("the extension was updated – reload this page (F5) and start again"); return; }
    // While its tab is behind another one, a page loads no pictures: scrolling on would skip them.
    if (document.hidden) { auto.stuckSince = now; auto.wasHidden = true; if (auto.holdPage != null) auto.holdSince = now; if (auto.badge) auto.badge.textContent = "⏸ Paused while this tab is behind another one"; return; }
    if (auto.wasHidden) { auto.wasHidden = false; setBadgeText(); }
    if (now - (auto.lastCheck || 0) > 2000) {
      auto.lastCheck = now;
      const waiting = siteIsChecking();
      if (waiting !== auto.siteWait && auto.badge) {
        auto.badge.textContent = waiting ? "⏸ Waiting – the site is checking or limiting requests…"
          : "⬇ Auto-scrolling (" + (SPEED_LABEL[auto.speedName] || auto.speedName) + ") – click or press Esc to stop";
      }
      auto.siteWait = waiting;
    }
    if (auto.siteWait) { auto.stuckSince = now; return; }
    if (now - (auto.lastPageCheck || 0) > 400) { auto.lastPageCheck = now; auto.holding = pageHold(now); }
    if (auto.holding) { auto.stuckSince = now; return; }
    if (auto.dynamic && now >= auto.phaseEnd) nextPhase(now);
    if (auto.paused) { auto.stuckSince = now; return; }
    const t = auto.targets[auto.i];
    auto.carry += auto.step;
    const px = Math.floor(auto.carry);
    auto.carry -= px;
    t.scrollTop += px;
    const pos = posOf(t);
    if (pos !== auto.lastPos) { auto.lastPos = pos; auto.stuckSince = Date.now(); return; }
    const stuck = Date.now() - auto.stuckSince;
    // This area doesn't move at all: try the next scrollable area.
    if (stuck > 1500 && auto.lastPos <= 0 && auto.i < auto.targets.length - 1) {
      auto.i++; auto.lastPos = -1; auto.stuckSince = Date.now(); return;
    }
    // Reached the bottom and nothing new loaded for 10 seconds: done.
    // With "download & close" on: 5 seconds at the bottom, then save the ZIP automatically.
    if (auto.finish && stuck > 5000) {
      const b = auto.badge, zipName = auto.zipName;
      auto.badge = null;
      stopAuto();
      if (b) { b.textContent = "⬇ Reached the end – downloading ZIP…"; b.style.background = "#16a34a"; }
      chrome.runtime.sendMessage({ type: "autoFinish", title: document.title, name: zipName, expected: totalPages() })
        .then((r) => {
          if (b && r && r.filling) { b.textContent = `↩ Going back for ${r.count} skipped page${r.count > 1 ? "s" : ""} before saving…`; b.style.background = "#2563eb"; return; }
          if (!b || !r || !r.incomplete) return;
          // Pages are missing (e.g. the site stopped sending them): nothing is saved.
          b.textContent = `⚠ Only ${r.got} of ${r.expected} pages loaded – NOT saved. ` +
            (r.batch ? "Batch stopped: change the settings and press Start to redo this book from page 1." : "Try again more slowly.");
          b.style.background = "#dc2626";
        }).catch(() => {});
      return;
    }
    if (stuck > 10000) stopAuto("Reached the end");
  }

  // Don't scroll past a page that hasn't loaded yet: wait for it (up to 20 s),
  // then note it and go on (the crawl goes back for noted pages before saving).
  // If 5 pages in a row don't load, the site is probably limiting: wait without
  // moving on until pages load again.
  const PAGE_WAIT = 20000;
  function visiblePages() {
    const t = auto.targets[auto.i];
    const root = t === document.scrollingElement || t === document.documentElement || t === document.body;
    const box = root ? { top: 0, bottom: innerHeight } : t.getBoundingClientRect();
    const out = new Set();
    // HathiTrust adds a page's <img> only when it starts loading it, so look at the page's frame instead.
    const frames = book() ? document.querySelectorAll(".page[data-seq]") : document.querySelectorAll('[aria-labelledby^="caption"]');
    for (const el of frames) {
      const n = book() ? +el.dataset.seq : +(el.getAttribute("aria-labelledby").match(/^caption(\d+)$/) || [])[1];
      if (!n) continue;
      const r = el.getBoundingClientRect();
      if (r.height && r.bottom > box.top + 5 && r.top < box.bottom - 5) out.add(n);
    }
    return [...out];
  }
  function pageHold(now) {
    const vis = visiblePages();
    if (!vis.length) return false;
    auto.skipped ||= new Set(); auto.inRow ||= 0;
    const waitFor = vis.filter((n) => !captured.has("caption" + n) && !auto.skipped.has(n)).sort((a, b) => a - b)[0];
    if (auto.holdPage != null && captured.has("caption" + auto.holdPage)) auto.inRow = 0;   // it loaded
    if (waitFor == null) {
      if (vis.some((n) => captured.has("caption" + n))) auto.inRow = 0;
      if (auto.holdPage != null) setBadgeText();
      auto.holdPage = null; return false;
    }
    if (auto.holdPage !== waitFor) { auto.holdPage = waitFor; auto.holdSince = now; auto.forcedAt = 0; }
    // A page that failed once often can't load again until the book is reopened (HathiTrust's
    // reader is like that). When nothing loads any more, let the crawl open the book again after
    // a pause instead of waiting here for ever.
    if (auto.kind === "batch" && auto.inRow >= 5 && !auto.asked) {
      auto.asked = true;
      chrome.runtime.sendMessage({ type: "needCheck", kind: "stuck" }).catch(() => {});
    }
    // The page is on screen and looks loaded, but wasn't saved (its capture was
    // missed or failed): save it straight from the page now instead of waiting.
    const shownImg = loadedImg(waitFor);
    if (shownImg && now - auto.holdSince > 1500 && now - (auto.forcedAt || 0) > 3000) {
      auto.forcedAt = now;
      const u = shownImg.currentSrc || shownImg.src;
      if (u.startsWith("blob:")) captureUrl(u, "caption" + waitFor, shownImg, true);
      else { reported.delete(u); add(u, "caption" + waitFor); }
    }
    const limiting = auto.inRow >= 5;
    if (!limiting && now - auto.holdSince > PAGE_WAIT) {
      auto.skipped.add(waitFor); auto.inRow++;
      auto.holdPage = null;
      setBadgeText();
      return pageHold(now);
    }
    if (auto.badge) {
      auto.badge.textContent = limiting
        ? `⏸ Pages stopped loading (page ${waitFor}) – the site may be limiting. Waiting; scrolling goes on when pages load again.`
        : shownImg ? `⏳ Saving page ${waitFor}…` : `⏳ Waiting for page ${waitFor} to load…`;
      auto.badge.style.background = limiting ? "#dc2626" : "#2563eb";
    }
    return true;
  }
  function loadedImg(n) {
    for (const img of document.querySelectorAll(`img[aria-labelledby="caption${n}"]`)) {
      const u = img.currentSrc || img.src || "";
      if (img.complete && img.naturalWidth > 50 && img.naturalHeight > 50 && !u.startsWith("data:")) return img;
    }
    return null;
  }
  function setBadgeText() {
    if (!auto || !auto.badge) return;
    auto.badge.style.background = "#2563eb";
    auto.badge.textContent = "⬇ Auto-scrolling (" + (SPEED_LABEL[auto.speedName] || auto.speedName) + ") – click or press Esc to stop";
  }

  function stopAuto(msg) {
    if (!auto) return;
    clearInterval(auto.timer);
    removeEventListener("keydown", onKey, true);
    const b = auto.badge;
    auto = null;
    if (b) {
      if (msg) { b.textContent = "✓ Auto-scroll: " + msg; b.style.background = "#16a34a"; setTimeout(() => b.remove(), 4000); }
      else b.remove();
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === "state") setEnabled(msg.enabled);
    if (window !== window.top) return;
    if (msg.type === "autoscroll") {
      if (!msg.on) {
        if (msg.byYou && book()) ICReader.stopByYou();
        if (msg.byYou) stopByYou();
        if (book()) ICReader.stop();
        stopAuto("Stopped");
        sendResponse({ ok: true });
        return;
      }
      if (siteIsChecking()) {
        if (HUMAN_CHECK.test(document.title + " " + (document.body ? document.body.innerText : ""))) sendResponse({ ok: false, checking: true, error: "The site is checking your browser. Pass the check first." });
        else sendResponse({ ok: false, limited: true, error: "The site says: too many requests. Try again later." });
        return;
      }
      // HathiTrust books are saved page by page (reader.js), unless you chose scrolling.
      chrome.storage.local.get({ way: "pages", autoFinish: false }).then(async (st) => {
        const b = book(), byPage = st.way !== "scroll" || msg.only;
        if (b && !b.open) sendResponse({ ok: false, noAccess: true, error: "HathiTrust doesn't show this book's pages to you (search only)" });
        else if (!b && byPage && msg.reader) sendResponse({ ok: false, error: "the number of pages could not be read" });   // never save a book without knowing when it's complete
        else if (b && byPage) {
          stopAuto();
          sendResponse(await ICReader.start({ kind: msg.kind, speed: msg.speed, name: msg.name, only: msg.only, finish: msg.finish || st.autoFinish }));
        } else sendResponse(startAuto(msg.speed, msg.name, msg.finish, msg.kind));
      }).catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (msg.type === "pageCount") sendResponse({ total: htTotal(), checking: siteIsChecking() });
    else if (msg.type === "autoscrollState") {
      const b = book();
      sendResponse({ running: !!auto, speed: auto ? auto.speedName : "", ...(b ? ICReader.state() || {} : {}), book: b ? b.total : 0 });
    }
  });

  chrome.storage.local.get({ enabled: false }).then((s) => setEnabled(s.enabled));
})();
