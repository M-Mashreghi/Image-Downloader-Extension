// Image Collector - background service worker.
// Keeps the ordered, de-duplicated list of images in chrome.storage.local
// (and bytes of in-page blob: images in IndexedDB) so nothing is lost when
// the service worker goes to sleep.
importScripts("db.js");

const ICON = (state) => ({
  16: `icons/${state}16.png`, 32: `icons/${state}32.png`,
  48: `icons/${state}48.png`, 128: `icons/${state}128.png`
});

let enabled = false;
let siteOnly = "";        // hostname, or "" for every site
let images = [];          // [{ tab, url, page, name?, stored? }] – every tab has its own collection
let seen = new Set();
let ready = load();
let saveTimer = null;
let onlyTabId = null;     // during a batch crawl: collect only from the crawl tab

async function load() {
  const s = await chrome.storage.local.get({ enabled: false, images: [], siteOnly: "" });
  enabled = s.enabled;
  const bs = await chrome.storage.local.get({ batch: null });
  onlyTabId = bs.batch && bs.batch.running ? bs.batch.tabId : null;
  siteOnly = s.siteOnly;
  images = s.images;
  images = images.filter((i) => i.tab != null);
  seen = new Set(images.map((i) => i.tab + "|" + i.url));
  updateBadge();
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    chrome.storage.local.set({ images });
  }, 300);
}

const tabImages = (tab) => images.filter((i) => i.tab === tab);
const tabCount = (tab) => { let n = 0; for (const i of images) if (i.tab === tab) n++; return n; };
// The badge shows the count of the tab you are looking at (each tab has its own).
function updateBadge(tab) {
  chrome.action.setIcon({ path: ICON(enabled ? "on" : "off") });
  chrome.action.setBadgeBackgroundColor({ color: enabled ? "#2563eb" : "#6b7280" });
  const tabs = tab != null ? [tab] : [...new Set(images.map((i) => i.tab))];
  const one = (t) => {
    const n = tabCount(t);
    chrome.action.setBadgeText({ tabId: t, text: n ? String(n > 9999 ? "9999+" : n) : "" }).catch(() => {});
    chrome.action.setTitle({ tabId: t, title: `Image Collector (${enabled ? "ON" : "OFF"}) - ${n} images in this tab` + (siteOnly ? ` from ${siteOnly}` : "") }).catch(() => {});
  };
  if (tab == null) chrome.tabs.query({}).then((all) => all.forEach((t) => one(t.id))).catch(() => {});
  else tabs.forEach(one);
}

// Empty one tab's collection (and the saved bytes no other tab uses).
async function clearTab(tab) {
  const gone = images.filter((i) => i.tab === tab);
  if (!gone.length) return;
  images = images.filter((i) => i.tab !== tab);
  seen = new Set(images.map((i) => i.tab + "|" + i.url));
  const keep = new Set(images.map((i) => i.stored).filter(Boolean));
  for (const g of gone) if (g.stored && !keep.has(g.stored)) await DB.del(g.stored).catch(() => {});
  await chrome.storage.local.set({ images });
  updateBadge(tab);
}

// A tab opening a different book (another ?id=… in the link) starts with an empty collection.
const tabBook = new Map();
const bookId = (u) => { try { return new URL(u).searchParams.get("id") || ""; } catch { return ""; } };
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (!info.url) return;
  await ready;
  const id = bookId(info.url), prev = tabBook.get(tabId);
  if (id) { if (prev && prev !== id) await clearTab(tabId); tabBook.set(tabId, id); }
});
chrome.tabs.onRemoved.addListener(async (tabId) => { await ready; tabBook.delete(tabId); await clearTab(tabId); });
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
  const have = new Set();
  for (const i of tabImages(tab)) { const m = (i.name || "").match(/^caption(\d+)$/); if (m) have.add(+m[1]); }
  const got = expected ? [...have].filter((n) => n >= 1 && n <= expected).length : have.size;
  const missing = [];
  const all = [];
  for (let n = 1; n <= expected; n++) if (!have.has(n)) all.push(n);
  return { expected, got, missing: all.slice(0, 10), all, incomplete: expected > 0 && got < expected };
}

function tabAllowed(tabId) { return tabId !== scanTabId && (onlyTabId == null || tabId === onlyTabId); }

function addImages(items, page, tabId) {
  if (!enabled || tabId == null || tabId < 0 || !pageAllowed(page) || !tabAllowed(tabId)) return 0;
  let added = 0;
  for (const it of items) {
    const url = (typeof it === "string" ? it : it.url || "").trim();
    const name = typeof it === "string" ? "" : it.name || "";
    if (!isImageUrl(url)) continue;
    if (seen.has(tabId + "|" + url)) {
      // Seen first by the network listener; keep the name the page gave it.
      if (name) { const ex = images.find((i) => i.tab === tabId && i.url === url); if (ex && !ex.name) { ex.name = name; scheduleSave(); } }
      continue;
    }
    seen.add(tabId + "|" + url);
    images.push(name ? { tab: tabId, url, page: page || "", name } : { tab: tabId, url, page: page || "" });
    added++;
  }
  if (added) { scheduleSave(); updateBadge(tabId); }
  return added;
}

// A blob: image the page made itself. The content script sends its bytes;
// we keep them in IndexedDB and de-duplicate by content.
async function addBlob(msg, page, tabId) {
  if (!enabled || tabId == null || tabId < 0 || !pageAllowed(page) || !tabAllowed(tabId)) return -1;
  const res = await fetch(msg.dataUrl);
  const buf = await res.arrayBuffer();
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))]
    .slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
  // Same picture under a different label (e.g. two blank book pages) is kept as its own file.
  const key = "stored:" + (msg.name ? msg.name + ":" : "") + hash;
  if (seen.has(tabId + "|" + key)) return 0;
  seen.add(tabId + "|" + key);
  await DB.put(hash, { type: res.headers.get("content-type") || "", data: buf });
  images.push({ tab: tabId, url: key, page: page || "", name: msg.name || "", stored: hash, source: msg.source || "" });
  scheduleSave();
  updateBadge(tabId);
  return 1;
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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    await ready;
    const page = sender.tab ? sender.tab.url : msg.page;
    switch (msg.type) {
      case "found":
        sendResponse({ added: addImages(msg.urls, page, sender.tab ? sender.tab.id : -1) });
        break;
      case "foundBlob":
        // ok: the picture is stored (now or before). Not ok: the page may try again.
        { const n = await addBlob(msg, page, sender.tab ? sender.tab.id : -1).catch(() => -1); sendResponse({ added: Math.max(0, n), ok: n >= 0 }); }
        break;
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
        if (sender.tab && await batchOwns(sender.tab.id)) { sendResponse(await batchSave(sender.tab.id, msg)); break; }
        const chk = pageCheck(msg.expected, sender.tab && sender.tab.id);
        if (chk.incomplete) { sendResponse(chk); break; }
        // Auto-scroll reached the end: build + save the ZIP in a background tab,
        // which then closes the page that was scrolled.
        const { skipSmall } = await chrome.storage.local.get({ skipSmall: false });
        const q = new URLSearchParams({ skipSmall: skipSmall ? "1" : "0", auto: "1", tab: String(sender.tab ? sender.tab.id : ""),
          closeTab: String(sender.tab ? sender.tab.id : ""), title: msg.title || "", name: msg.name || "" });
        chrome.tabs.create({ url: chrome.runtime.getURL("download.html?" + q), active: false });
        sendResponse({ ok: true });
        break;
      }
      case "batchStart": await batchStart(msg); sendResponse({ ok: true }); break;
      case "batchPause": await batchPause(); sendResponse({ ok: true }); break;
      case "batchResume": await batchResume(); sendResponse({ ok: true }); break;
      case "batchStop": await batchStop(); sendResponse({ ok: true }); break;
      case "batchDone": await batchItemDone(msg); sendResponse({ ok: true }); break;
      case "repairStart": {
        const b = await getBatch(), sc = await getScan(), f = await getFill();
        if ((b && b.running) || (sc && sc.running) || (f && f.running)) { sendResponse({ error: "Pause the crawl / deep search / other repair first." }); break; }
        const { batchSettings } = await chrome.storage.local.get({ batchSettings: null });
        const wait = Math.min(15, Math.max(5, batchSettings ? +batchSettings.wait || 6 : 6));
        await fillStart({ mode: "repair", url: msg.url, missing: msg.missing, key: msg.key, name: msg.name, path: msg.path, expected: msg.expected, queued: !!msg.queued, wait, tabId: f && f.tabId });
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
        sendResponse({ images: msg.tabId != null ? tabImages(+msg.tabId) : [] });
        break;
      case "clear":
        if (msg.tabId == null) { sendResponse(state()); break; }
        await clearTab(+msg.tabId);
        await chrome.storage.local.set({ zipName: "" });
        // Lets that page report its images again.
        chrome.tabs.sendMessage(+msg.tabId, { type: "state", enabled }).catch(() => {});
        sendResponse(state(+msg.tabId));
        break;
      default:
        sendResponse({});
    }
  })();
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

// Tab numbers start over when the browser restarts: old collections are dropped.
chrome.runtime.onStartup.addListener(async () => { await ready; images = []; seen = new Set(); await chrome.storage.local.set({ images }); await DB.clear().catch(() => {}); });
chrome.runtime.onInstalled.addListener(() => ready);

// ======================= Batch crawl =======================
// Opens each book in one crawl tab: wait -> auto-scroll from page 1 ->
// save the ZIP with the book's name -> next book. State lives in storage so it
// survives the service worker sleeping.
importScripts("batch-engine.js");
importScripts("scan-engine.js");
importScripts("fill-engine.js");
