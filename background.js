// Image Collector - background service worker.
// Keeps the ordered, de-duplicated list of images (and the bytes of images made
// inside pages) in IndexedDB, so nothing is lost when the service worker sleeps.
importScripts("db.js");
const SCRIPT_VERSION = "3.1.0";   // same as in manifest.json (see fresh.js)

const ICON = (state) => ({
  16: `icons/${state}16.png`, 32: `icons/${state}32.png`,
  48: `icons/${state}48.png`, 128: `icons/${state}128.png`
});

let enabled = false;
let siteOnly = "";        // hostname, or "" for every site
let images = [];          // [{ k, tab, url, page, name?, stored?, source? }] – every tab has its own collection
let seen = new Set();     // tab|url
let byPage = new Map();   // tab|N -> the image saved as captionN
let nextK = 1;
let onlyTabId = null;     // during a batch crawl or repair: collect only from that tab
const tabBook = new Map();   // tab -> id of the book it shows
let ready = load();

async function load() {
  const s = await chrome.storage.local.get({ enabled: false, siteOnly: "", images: null, batch: null, fill: null });
  enabled = s.enabled;
  siteOnly = s.siteOnly;
  images = (await DB.items().catch(() => [])) || [];
  nextK = images.reduce((m, i) => Math.max(m, i.k), 0) + 1;
  if (s.images) {
    // Up to version 2.9 the list was kept in one piece in chrome.storage.
    const old = s.images.filter((i) => i.tab != null).map((i) => ({ ...i, k: nextK++ }));
    if (old.length) { images.push(...old); await DB.putItems(old).catch(() => {}); }
    await chrome.storage.local.remove("images");
  }
  reindex();
  const st = await chrome.storage.session.get({ tabBook: {} });
  for (const [t, id] of Object.entries(st.tabBook)) tabBook.set(+t, id);
  onlyTabId = s.batch && s.batch.running ? s.batch.tabId : s.fill && s.fill.running && s.fill.mode === "repair" ? s.fill.tabId : null;
  updateBadge();
}

function pageNo(name) { const m = (name || "").match(/^caption(\d+)$/); return m ? +m[1] : 0; }
// Height the picture was asked for (…&height=857), 0 if not known.
function heightOf(src) { const m = (src || "").match(/[?&]height=(\d+)/); return m ? +m[1] : 0; }
function reindex() {
  seen = new Set(images.map((i) => i.tab + "|" + i.url));
  byPage = new Map();
  for (const i of images) { const n = pageNo(i.name); if (n) byPage.set(i.tab + "|" + n, i); }
}

const tabImages = (tab) => images.filter((i) => i.tab === tab);
const tabCount = (tab) => { let n = 0; for (const i of images) if (i.tab === tab) n++; return n; };
// The badge shows the count of the tab you are looking at (each tab has its own).
function updateBadge(tab) {
  chrome.action.setIcon({ path: ICON(enabled ? "on" : "off") });
  const need = needYou.size > 0;   // shown on every tab, because you're probably looking at another one
  const one = (t) => {
    const n = tabCount(t);
    chrome.action.setBadgeBackgroundColor({ tabId: t, color: need ? "#dc2626" : enabled ? "#2563eb" : "#6b7280" }).catch(() => {});
    chrome.action.setBadgeText({ tabId: t, text: need ? "!" : n ? String(n > 9999 ? "9999+" : n) : "" }).catch(() => {});
    chrome.action.setTitle({ tabId: t, title: need ? "The site wants to check that you're human: open the crawl tab and pass the check"
      : `Image Collector (${enabled ? "ON" : "OFF"}) - ${n} images in this tab` + (siteOnly ? ` from ${siteOnly}` : "") }).catch(() => {});
  };
  if (tab == null) chrome.tabs.query({}).then((all) => all.forEach((t) => one(t.id))).catch(() => {});
  else if (typeof tab === "number") one(tab);
}
const needYou = new Set();   // tabs where the site shows a human check

function countChanged(tab) {
  updateBadge(tab);
  chrome.runtime.sendMessage({ type: "count", tab, count: tabCount(tab) }).catch(() => {});   // an open popup
}

async function dropItems(gone) {
  if (!gone.length) return;
  const g = new Set(gone);
  images = images.filter((i) => !g.has(i));
  reindex();
  const keep = new Set(images.map((i) => i.stored).filter(Boolean));
  await DB.delItems(gone.map((i) => i.k), gone.map((i) => i.stored).filter((h) => h && !keep.has(h))).catch(() => {});
}
// Empty one tab's collection (and the saved bytes no other tab uses).
async function clearTab(tab) {
  await dropItems(tabImages(tab));
  countChanged(tab);
}

// ---- Books: pages stay with their book, not only with the tab ----
const bookId = (u) => { try { return (new URL(u).searchParams.get("id") || "").split(";")[0]; } catch { return ""; } };
const isReader = (u) => { try { const x = new URL(u); return x.hostname === "babel.hathitrust.org" && x.pathname.startsWith("/cgi/pt") && !!bookId(u); } catch { return false; } };
const bookOf = (i) => bookId(i.page) || bookId(i.source);
const sameBook = (a, b) => isReader(a) && bookId(a) === bookId(b);
const PARK = "book:";        // "tab" of pages whose tab is gone; kept so a crawl can go on later
const tabKey = (t) => (String(t).startsWith(PARK) ? String(t) : +t);
const KEEP_BOOKS = 4;        // at most this many unfinished books are kept

// The page numbers a tab has of the book it shows.
function pagesIn(tab) {
  const have = new Set(), book = tabBook.get(tab);
  for (const i of tabImages(tab)) { const n = pageNo(i.name); if (n && (!book || !bookOf(i) || bookOf(i) === book)) have.add(n); }
  return have;
}

function setTabBook(tab, id) {
  id ? tabBook.set(tab, id) : tabBook.delete(tab);
  chrome.storage.session.set({ tabBook: Object.fromEntries(tabBook) }).catch(() => {});
}

// Put a tab's pages of this book aside (its tab was closed, or another book is next).
async function parkBook(id, tab) {
  if (!id) return clearTab(tab);
  const mine = tabImages(tab), keep = mine.filter((i) => pageNo(i.name) && bookOf(i) === id && !byPage.has(PARK + id + "|" + pageNo(i.name)));
  await dropItems(mine.filter((i) => !keep.includes(i)));
  const at = Date.now();
  for (const i of keep) { i.tab = PARK + id; i.at = at; }
  reindex();
  await DB.putItems(keep).catch(() => {});
  // Unfinished books don't pile up: the oldest go first.
  const last = new Map();
  for (const i of images) if (typeof i.tab === "string") last.set(i.tab, Math.max(last.get(i.tab) || 0, i.at || 0));
  const old = [...last].sort((a, b) => b[1] - a[1]).slice(KEEP_BOOKS).map((x) => x[0]);
  if (old.length) await dropItems(images.filter((i) => old.includes(i.tab)));
  countChanged(tab);
}
async function dropBook(id) { if (id) await dropItems(images.filter((i) => i.tab === PARK + id)); }

// A tab is about to save this book: keep its pages that are already here (in the
// tab, or put aside earlier) and drop everything else. Returns how many there are.
async function adoptBook(id, tab) {
  if (!id) { await clearTab(tab); return 0; }
  await dropItems(tabImages(tab).filter((i) => !pageNo(i.name) || bookOf(i) !== id));
  const back = images.filter((i) => i.tab === PARK + id);
  const dup = back.filter((i) => byPage.has(tab + "|" + pageNo(i.name)));
  await dropItems(dup);
  const move = back.filter((i) => !dup.includes(i));
  for (const i of move) { i.tab = tab; delete i.at; }
  reindex();
  if (move.length) await DB.putItems(move).catch(() => {});
  setTabBook(tab, id);
  countChanged(tab);
  return tabImages(tab).length;
}

// A tab opening a different book (another ?id=… in the link) starts with an empty collection.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  await ready;
  if (info.status) updateBadge(tabId);   // Chrome empties a tab's badge when it opens another page
  if (!info.url) return;
  const id = bookId(info.url), prev = tabBook.get(tabId);
  if (!id || prev === id) return;
  setTabBook(tabId, id);
  if (!prev) return;
  // A crawl or repair isn't done with the book that was here: keep its pages.
  if (await unfinishedBook(tabId) === prev) await parkBook(prev, tabId);
  else await clearTab(tabId);
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  await ready;
  const id = tabBook.get(tabId);
  setTabBook(tabId, "");
  setNeedYou(tabId, false);
  // The crawl's or a repair's tab was closed: keep that book's pages, so it can go on later.
  if (id && await unfinishedBook(tabId) === id) await parkBook(id, tabId);
  else await clearTab(tabId);
  await batchTabClosed(tabId);
  await fillTabClosed(tabId);
  await scanTabClosed(tabId);
});
// The book a crawl or a repair is still working on in this tab ("" = none).
async function unfinishedBook(tabId) {
  const b = await getBatch(), f = await getFill();
  const it = b && b.tabId === tabId && b.items && b.items[b.idx];
  if (it && it.status !== "done") return bookId(it.url);
  return f && f.mode === "repair" && f.tabId === tabId && !f.built ? bookId(f.url) : "";
}
chrome.tabs.onActivated.addListener(({ tabId }) => updateBadge(tabId));

function hostOf(u) {
  try { return new URL(u).hostname; } catch { return ""; }
}

// With "only this website" on, accept a page if it is that site or one of its subdomains.
function pageAllowed(page) {
  if (!siteOnly) return true;
  const h = hostOf(page);
  return h === siteOnly || h.endsWith("." + siteOnly);
}

function isImageUrl(url) {
  return typeof url === "string" && /^(https?:|data:image\/)/i.test(url) && url.length < 2_000_000;
}

// Compare the pages collected (images named captionN) with the book's page count.
function pageCheck(expected, tab) {
  expected = +expected || 0;
  const have = pagesIn(tab);
  const got = expected ? [...have].filter((n) => n >= 1 && n <= expected).length : have.size;
  const all = [];
  for (let n = 1; n <= expected; n++) if (!have.has(n)) all.push(n);
  return { expected, got, missing: all.slice(0, 10), all, incomplete: expected > 0 && got < expected };
}

function tabAllowed(tabId) { return tabId !== scanTabId && (onlyTabId == null || tabId === onlyTabId); }
// Why pictures from this page can't be kept right now ("" = they can).
function whyNot(page, tabId) {
  if (tabId == null || tabId < 0) return "tab";
  return !enabled ? "off" : !pageAllowed(page) ? "site" : !tabAllowed(tabId) ? "otherTab" : "";
}

function remember(it) {
  it.k = nextK++;
  images.push(it);
  seen.add(it.tab + "|" + it.url);
  const n = pageNo(it.name);
  if (n) byPage.set(it.tab + "|" + n, it);
  return it;
}

function addImages(items, page, tabId) {
  if (whyNot(page, tabId)) return 0;
  const fresh = [], book = isReader(page);
  for (const it of items) {
    const url = (typeof it === "string" ? it : it.url || "").trim();
    const name = typeof it === "string" ? "" : it.name || "";
    if (!isImageUrl(url)) continue;
    if (book && !url.includes("/cgi/imgsrv/")) continue;   // a book's pages only, not the website's logos and icons
    if (seen.has(tabId + "|" + url)) {
      // Seen first by the network listener; keep the name the page gave it.
      if (name) { const ex = images.find((i) => i.tab === tabId && i.url === url); if (ex && !ex.name) { ex.name = name; reindex(); DB.putItems([ex]).catch(() => {}); } }
      continue;
    }
    fresh.push(remember(name ? { tab: tabId, url, page: page || "", name } : { tab: tabId, url, page: page || "" }));
  }
  if (fresh.length) { DB.putItems(fresh).catch(() => {}); countChanged(tabId); }
  return fresh.length;
}

// A picture made inside the page (blob:), or a book page. Its bytes are kept in
// IndexedDB. Answers ok only when it is really stored.
async function addBlob(msg, page, tabId) {
  const no = whyNot(page, tabId);
  if (no) return { ok: false, why: no };
  // The tab moved on to another book while this page was on its way: it isn't part of that book.
  const book = bookId(msg.at || page) || bookId(msg.source), now = tabBook.get(tabId);
  if (book && now && book !== now) return { ok: false, why: "otherBook" };
  // One picture per book page: the first one, unless a larger one comes later.
  const n = pageNo(msg.name), before = () => (n && byPage.get(tabId + "|" + n)) || null;
  const enough = (o) => o && o.stored && (!book || bookOf(o) === book) && heightOf(msg.source) <= heightOf(o.source);
  if (enough(before())) return { ok: true, added: 0 };
  const res = await fetch(msg.dataUrl);
  const buf = await res.arrayBuffer();
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))]
    .slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
  // Same picture under a different label (e.g. two blank book pages) is kept as its own file.
  const key = "stored:" + (msg.name ? msg.name + ":" : "") + hash;
  const old = before();
  if (enough(old) || seen.has(tabId + "|" + key)) return { ok: true, added: 0 };
  const it = remember({ tab: tabId, url: key, page: msg.at || page || "", name: msg.name || "", stored: hash, source: msg.source || "" });
  try {
    await DB.putItem(it, hash, { type: res.headers.get("content-type") || "", data: buf });
  } catch (e) {
    images = images.filter((i) => i !== it);
    reindex();
    return { ok: false, why: "store", error: e && e.message };
  }
  if (old) await dropItems([old]);
  countChanged(tabId);
  return { ok: true, added: old ? 0 : 1 };
}

// Catch images the network loads (CSS backgrounds, lazy loads, etc.).
chrome.webRequest.onCompleted.addListener(
  async (d) => {
    await ready;
    if (!enabled || d.statusCode < 200 || d.statusCode >= 300) return;
    if (d.initiator && d.initiator.startsWith("chrome-extension://")) return;
    addImages([d.url], d.documentUrl || d.initiator || "", d.tabId);
  },
  { urls: ["<all_urls>"], types: ["image"] }
);

async function broadcastState() {
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    chrome.tabs.sendMessage(t.id, { type: "state", enabled }).catch(() => {});
  }
}

function state(tab) {
  return { enabled, siteOnly, count: tab != null ? tabCount(tab) : images.length };
}

// Opens the page that builds and saves the ZIP of one tab's collection.
async function openSavePage(tab, extra) {
  const { skipSmall } = await chrome.storage.local.get({ skipSmall: false });
  const q = new URLSearchParams({ skipSmall: skipSmall ? "1" : "0", auto: "1", tab: String(tab), ...extra });
  return chrome.tabs.create({ url: chrome.runtime.getURL("download.html?" + q), active: false });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    await ready;
    const tab = sender.tab ? sender.tab.id : -1;
    const page = sender.tab ? sender.tab.url : msg.page;
    switch (msg.type) {
      case "found":
        sendResponse({ added: addImages(msg.urls, page, tab) });
        break;
      case "foundBlob":
        // ok: the picture is stored (now or before). Not ok: the page may try again.
        sendResponse(await addBlob(msg, page, tab).catch((e) => ({ ok: false, why: "error", error: e.message })));
        break;
      case "havePages":
        // Pages of this book that are stored, at (about) the size asked for.
        sendResponse({ pages: tabImages(tab).filter((i) => pageNo(i.name) && i.stored && bookOf(i) === msg.id &&
          (!heightOf(i.source) || heightOf(i.source) >= (msg.height || 0) * 0.8)).map((i) => pageNo(i.name)) });
        break;
      case "savedPage": {
        // The book scrolls past a page that is here already: show that one instead of asking the site again.
        const it = byPage.get(tab + "|" + msg.n), p = it && it.stored ? await DB.get(it.stored).catch(() => null) : null;
        if (!p) { sendResponse({}); break; }
        const b = new Uint8Array(p.data); let s = "";
        for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768));
        sendResponse({ data: btoa(s), mime: p.type });
        break;
      }
      case "wait":
        // Timers in tabs you aren't looking at are slowed down by Chrome; here they aren't.
        await new Promise((ok) => setTimeout(ok, Math.min(20000, Math.max(0, +msg.ms || 0))));
        sendResponse({ ok: true });
        break;
      case "progress": noteProgress(tab, msg); sendResponse({ ok: true }); break;
      case "needCheck": sendResponse(await needCheck(tab, msg.kind)); break;
      case "pagesEnd": await repairPagesEnd(tab, msg); sendResponse({ ok: true }); break;
      case "pagesStopped": await pagesStopped(tab, msg.why); sendResponse({ ok: true }); break;
      case "stoppedByYou":
        if (await batchOwns(tab)) await batchPause();
        else if (await fillOwns(tab)) await fillStop();
        sendResponse({ ok: true });
        break;
      case "version": sendResponse({ version: SCRIPT_VERSION }); break;
      case "getState":
        sendResponse(state(msg.tabId));
        break;
      case "setEnabled":
        enabled = !!msg.enabled;
        await chrome.storage.local.set({ enabled });
        updateBadge();
        broadcastState();
        sendResponse(state(msg.tabId));
        break;
      case "setSiteOnly":
        siteOnly = msg.site || "";
        await chrome.storage.local.set({ siteOnly });
        updateBadge();
        broadcastState();
        sendResponse(state(msg.tabId));
        break;
      case "autoFinish": {
        if (sender.tab && await batchOwns(tab)) { sendResponse(await batchSave(tab, msg)); break; }
        const chk = pageCheck(msg.expected, tab);
        if (chk.incomplete) { sendResponse(chk); break; }
        if (msg.pages && !msg.finish) { sendResponse({ ok: true }); break; }   // all here; you press Download ZIP yourself
        // The end was reached: build + save the ZIP in a background tab,
        // which then closes the page that was saved.
        await openSavePage(tab, { closeTab: String(tab), title: msg.title || "", name: msg.name || "", expected: String(chk.expected || 0) });
        sendResponse({ ok: true, saving: true });
        break;
      }
      case "batchStart": await batchStart(msg); sendResponse({ ok: true }); break;
      case "batchPause": await batchPause(); sendResponse({ ok: true }); break;
      case "batchResume": await batchResume(msg); sendResponse({ ok: true }); break;
      case "batchStop": await batchStop(); sendResponse({ ok: true }); break;
      case "saveKept": sendResponse(await batchSaveKept(msg.key)); break;
      case "batchDone": await batchItemDone(msg); sendResponse({ ok: true }); break;
      case "repairStart": {
        const b = await getBatch(), sc = await getScan(), f = await getFill();
        if ((b && b.running) || (sc && sc.running) || (f && f.running)) { sendResponse({ error: "Pause the crawl / deep search / other repair first." }); break; }
        const { batchSettings } = await chrome.storage.local.get({ batchSettings: null });
        const wait = Math.min(15, Math.max(3, batchSettings ? +batchSettings.wait || 6 : 6));
        await fillStart({ mode: "repair", url: msg.url, missing: msg.missing, key: msg.key, name: msg.name, path: msg.path, expected: msg.expected, queued: !!msg.queued,
          speed: (batchSettings && batchSettings.speed) || "slow", wait, tabId: f && f.tabId });
        sendResponse({ ok: true });
        break;
      }
      case "repairStop": await fillStop(); sendResponse({ ok: true }); break;
      case "repairImages": sendResponse(await fillImagesFor(msg.pages || [])); break;
      case "repairClear": await putFill(null); sendResponse({ ok: true }); break;
      case "scanStart": sendResponse(await scanStart(msg)); break;
      case "scanResume": await scanResume(); sendResponse({ ok: true }); break;
      case "scanStop": await scanStop(msg.keep); sendResponse({ ok: true }); break;
      case "expectName":
        wantedNames.set(msg.url, msg.filename);
        sendResponse({ ok: true });
        break;
      case "getImages":
        sendResponse({ images: msg.tabId != null ? tabImages(tabKey(msg.tabId)) : [] });
        break;
      case "clear":
        if (msg.tabId == null) { if (msg.book) await dropBook(msg.book); sendResponse(state()); break; }
        await clearTab(+msg.tabId);
        if (msg.book) await dropBook(msg.book);
        await chrome.storage.local.set({ zipName: "" });
        // Lets that page report its images again.
        chrome.tabs.sendMessage(+msg.tabId, { type: "state", enabled }).catch(() => {});
        sendResponse(state(+msg.tabId));
        break;
      default:
        sendResponse({});
    }
  })().catch((e) => { console.error(e); sendResponse({ ok: false, error: e && e.message }); });
  return true;
});

// Make sure our ZIPs keep the name we chose. Without this, Chrome (or another
// download-manager extension) can save blob: downloads under a random name.
const wantedNames = new Map();   // blob URL -> file name
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const name = wantedNames.get(item.url) || wantedNames.get(item.finalUrl);
  if (item.byExtensionId === chrome.runtime.id && name) {
    wantedNames.delete(item.url);
    suggest({ filename: name, conflictAction: "uniquify" });
  } else {
    suggest();
  }
});

// The browser started again: tab numbers start over, so old collections are dropped.
// Pages of a book that was being saved are kept, and the crawl waits for Start.
chrome.runtime.onStartup.addListener(async () => {
  await ready;
  const b = await getBatch(), f = await getFill();
  const it = b && b.items && b.items[b.idx];
  if (it && b.tabId != null && it.status !== "done") await parkBook(bookId(it.url), b.tabId);
  if (b) {
    b.tabId = null;
    if (b.running) { b.running = false; if (it && it.status !== "done") it.status = "queued"; }
    await putBatch(b);
  }
  if (f && f.mode === "repair" && f.tabId != null && !f.built) await parkBook(bookId(f.url), f.tabId);
  if (f) await fillStop(true);
  const s = await getScan();
  if (s) { s.tabId = null; s.running = false; await putScan(s); }
  tabBook.clear(); setTabBook(-1, "");
  await dropItems(images.filter((i) => typeof i.tab !== "string"));
  await DB.sweep().catch(() => {});
  updateBadge();
});
// The extension was updated while it was saving a book: open pages still run the old
// version, so open the book again; it goes on where it was.
chrome.runtime.onInstalled.addListener(async () => {
  await ready;
  const { reopenPage } = await chrome.storage.local.get({ reopenPage: "" });
  if (reopenPage) { await chrome.storage.local.remove("reopenPage"); chrome.tabs.create({ url: chrome.runtime.getURL(reopenPage) }); }
  const b = await getBatch(), f = await getFill();
  if (b && b.running) await reopenBatch(b);
  else if (f && f.running) await reopenFill(f);
});

// ======================= Batch crawl, repair, deep search =======================
// Open each book in one tab, one after the other. Their state lives in storage so
// it survives the service worker sleeping.
importScripts("scan-engine.js");
importScripts("batch-engine.js");
importScripts("fill-engine.js");
importScripts("watch-engine.js");
