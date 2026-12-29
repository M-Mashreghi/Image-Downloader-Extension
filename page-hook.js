// Image Collector - runs inside the page itself (MAIN world) from the very start.
// Some sites (e.g. book readers like HathiTrust) download each page image with
// fetch(), turn it into a short-lived blob: URL, and throw it away when you
// scroll on. This keeps a reference to those image blobs (and where they were
// downloaded from) so the extension can save the real file, even after the
// page has revoked the blob: URL.
(() => {
  if (window.__imageCollectorHook) return;
  window.__imageCollectorHook = true;

  const MAX = 300;
  const blobs = new Map();          // blob: URL -> { blob, src }
  const sourceOf = new WeakMap();   // Blob -> URL it was downloaded from
  // HathiTrust: the page pictures its reader downloaded, by their address. The reader
  // sometimes throws a picture away without ever showing it, so don't wait for that.
  const PAGE = /^https:\/\/babel\.hathitrust\.org\/cgi\/imgsrv\/image\?/;
  const pages = new Map();          // address -> Blob (the last 40)
  const ours = new WeakSet();       // answers and pictures that came from the extension itself (see the end)

  const origBlob = Response.prototype.blob;
  Response.prototype.blob = function () {
    const url = this.url, ok = this.ok;
    return origBlob.call(this).then((b) => {
      try {
        if (ours.has(this)) ours.add(b);
        if (url) sourceOf.set(b, url);
        if (ok && PAGE.test(url) && b.type.startsWith("image/")) {
          pages.set(url, b);
          if (pages.size > 40) pages.delete(pages.keys().next().value);
          window.postMessage({ __imageCollector: "page", src: url }, "*");
        }
      } catch {}
      return b;
    });
  };

  const origCreate = URL.createObjectURL;
  URL.createObjectURL = function (obj) {
    const u = origCreate.apply(this, arguments);
    try {
      if (obj instanceof Blob && !ours.has(obj) && (!obj.type || obj.type.startsWith("image/"))) {
        blobs.set(u, { blob: obj, src: sourceOf.get(obj) || "" });
        if (blobs.size > MAX) blobs.delete(blobs.keys().next().value);
      }
    } catch {}
    return u;
  };

  // Tell the extension the moment a page image is switched to a blob: URL,
  // so it can be saved even if the page swaps it out again right away.
  function announce(img, url) {
    try {
      if (typeof url === "string" && url.startsWith("blob:") && blobs.has(url)) {
        window.postMessage({ __imageCollector: "shown", url, label: img.getAttribute("aria-labelledby") || "" }, "*");
      }
    } catch {}
  }
  const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  if (desc && desc.set) {
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      ...desc,
      set(v) { desc.set.call(this, v); announce(this, String(v)); }
    });
  }
  const origSetAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    const r = origSetAttr.apply(this, arguments);
    if (this instanceof HTMLImageElement && String(name).toLowerCase() === "src") announce(this, String(value));
    return r;
  };

  window.addEventListener("message", async (e) => {
    const d = e.data;
    if (e.source !== window || !d) return;
    // The extension's part of this page just started: tell it about pages that came before.
    if (d.__imageCollector === "hello") { for (const src of pages.keys()) window.postMessage({ __imageCollector: "page", src }, "*"); return; }
    if (d.__imageCollector !== "get") return;
    const rec = d.src ? (pages.has(d.src) ? { blob: pages.get(d.src), src: d.src } : null) : blobs.get(d.url);
    if (!rec) { window.postMessage({ __imageCollector: "blob", id: d.id, ok: false }, "*"); return; }
    try {
      const buf = await rec.blob.arrayBuffer();
      window.postMessage({ __imageCollector: "blob", id: d.id, ok: true, buf, type: rec.blob.type, src: rec.src }, "*", [buf]);
    } catch {
      window.postMessage({ __imageCollector: "blob", id: d.id, ok: false }, "*");
    }
  });

  // ---- HathiTrust: the book scrolls along while the extension saves it (reader.js) ----
  // The reader asks the site for every page it shows, and the extension has just asked for the
  // same page. So meanwhile the reader's requests wait here and get the picture the extension
  // saved: the site is asked for each page once, and saving stays as quick as without scrolling.
  if (location.hostname !== "babel.hathitrust.org" || window !== window.top) return;
  let on = false, still = false;    // still: the book isn't being moved right now (you scrolled yourself)
  let siteFetch = null;             // the page's own fetch
  const held = new Map();           // page number -> the reader's requests for its picture
  const given = new Set();          // pages that got the extension's picture
  const texts = new Map();          // page number -> the reader's request for the hidden text of the page

  function standIn(input, init) {
    const site = () => siteFetch.call(window, input, init);
    const m = on && typeof input === "string" && /\/cgi\/imgsrv\/(image|html)\?/.exec(input);
    if (!m) return site();
    const q = new URL(input, location.href).searchParams, n = +q.get("seq");
    if (m[1] === "html") {
      // Nobody reads the text of a page that is passing by. It's loaded when the book stands still.
      if (still || !given.has(n)) return site();
      return new Promise((ok, no) => { texts.delete(n); texts.set(n, () => site().then(ok, no)); if (texts.size > 12) texts.delete(texts.keys().next().value); });
    }
    return new Promise((ok, no) => {
      const r = { site: () => { given.delete(n); site().then(ok, no); }, give: (blob, headers) => { given.add(n); const a = new Response(blob, { headers }); ours.add(a); ok(a); } };
      held.set(n, [...(held.get(n) || []), r]);
      window.postMessage({ __imageCollector: "wants", seq: n, height: +q.get("height") || 0 }, location.origin);
    });
  }
  function loadTexts() {
    const seen = [...document.querySelectorAll(".page[data-seq]")].filter((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).map((el) => +el.dataset.seq);
    for (const [n, go] of texts) if (seen.some((x) => Math.abs(x - n) <= 2)) go();
    texts.clear();
  }

  window.addEventListener("message", (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.__imageCollector !== "along") return;
    const take = (n) => { const l = held.get(n) || []; held.delete(n); return l; };
    if (d.do === "on") {
      if (!siteFetch) siteFetch = window.fetch;
      if (window.fetch === siteFetch) window.fetch = standIn;
      on = true; still = false;
    } else if (d.do === "page") take(d.seq).forEach((r) => r.give(d.blob, d.headers));
    else if (d.do === "site") take(d.seq).forEach((r) => r.site());
    else if (d.do === "moves") still = false;
    else if (d.do === "still") { still = true; loadTexts(); }
    else if (d.do === "off" && on) {
      on = false;
      // From here on the reader loads its pages itself again. (quiet: the site said to stay away, so not even these.)
      if (!d.quiet) { for (const n of [...held.keys()]) take(n).forEach((r) => r.site()); loadTexts(); }
      if (window.fetch === standIn) window.fetch = siteFetch;
    }
  });
})();
