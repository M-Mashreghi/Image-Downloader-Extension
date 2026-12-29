// Batch crawl engine (loaded by background.js).
//
// A book goes: queued -> loading (its page opens) -> waiting -> pages (saved page
// by page, reader.js) or scrolling (other sites) -> saving (the ZIP) -> done.

const CHECK_NOTE = "⏸ The site wants to check that you're human. Open the crawl tab and pass the check – saving goes on by itself.";
const AWAY_NOTE = "⏸ Another page is open in the crawl tab. In 2 min the book opens there again and goes on.";
const ENDED = ["done", "failed", "skipped", "incomplete"];

async function getBatch() { return (await chrome.storage.local.get({ batch: null })).batch; }
async function putBatch(b) {
  const f = b && b.running ? null : await getFill();
  onlyTabId = b && b.running ? b.tabId : f && f.running && f.mode === "repair" ? f.tabId : null;   // other tabs are ignored while crawling
  await chrome.storage.local.set({ batch: b });
}
async function batchOwns(tabId) { const b = await getBatch(); return !!(b && b.running && b.tabId === tabId); }

async function setItem(b, patch) {
  Object.assign(b.items[b.idx], patch);
  await putBatch(b);
}

// Collecting on, from every site.
async function prepareCollector() {
  enabled = true; siteOnly = "";
  await chrome.storage.local.set({ enabled, siteOnly, zipName: "" });
  updateBadge();
  broadcastState();
}

// The tab to save in: the one used before, or a new one in the current window.
async function crawlTab(tabId) {
  let tab = tabId != null ? await chrome.tabs.get(tabId).catch(() => null) : null;
  if (!tab) tab = await chrome.tabs.create({ url: "about:blank", active: true });
  // Chrome must not unload this tab to save memory while it's behind other tabs.
  await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
  return tab;
}

async function openCurrent(b) {
  const it = b.items[b.idx];
  const tab = await crawlTab(b.tabId);
  b.tabId = tab.id;
  it.status = "loading"; it.startedAt = Date.now(); it.tries = 0;
  delete it.error; delete it.note; delete it.away; delete it.refused; delete b.nextAt; delete b.recheckAt;
  await putBatch(b);
  await prepareCollector();
  // Pages of this book that are already here are kept: it goes on, it doesn't start over.
  it.kept = await adoptBook(bookId(it.url), tab.id);
  clearProgress();
  setNeedYou(tab.id, false);
  await putBatch(b);
  await showIn(tab, it.url);
}
// Open a book in the crawl tab. Page by page works behind other tabs, so you aren't
// pulled away from what you're doing; only scrolling needs the tab in front.
async function showIn(tab, url) {
  const { way } = await chrome.storage.local.get({ way: "pages" });
  await chrome.tabs.update(tab.id, way !== "scroll" && isReader(url) ? { url } : { url, active: true });
}

async function nextBook(b) {
  let idx = b.items.findIndex((i) => !ENDED.includes(i.status));
  if (idx < 0) {
    // Every book had its turn. Books with a few pages missing get one more try, for only those pages.
    idx = b.items.findIndex((i) => i.status === "incomplete" && !i.again && images.some((x) => x.tab === PARK + bookId(i.url)));
    if (idx >= 0) b.items[idx].again = true;
  }
  if (idx < 0) {
    b.running = false; b.finished = true; delete b.nextAt;
    await putBatch(b);
    clearProgress();
    return;
  }
  b.idx = idx;
  await openCurrent(b);
  watchOn();
}

// Go to the next book after the pause you chose. (Also checked by the watch timer,
// because the service worker may sleep during a long pause.)
async function nextBookSoon(b) {
  const ms = (b.gap || 0) * 1000;
  b.nextAt = Date.now() + ms;
  await putBatch(b);
  setTimeout(nextBookNow, ms);
}
async function nextBookNow() {
  const b = await getBatch();
  if (!b || !b.running || !b.nextAt || Date.now() < b.nextAt - 500) return;
  await nextBook(b);
}

async function batchStart(msg) {
  const old = await getBatch();
  if (old && old.running && await tabThere(old.tabId)) return;
  if (old && old.tabId != null) await putAside(old);
  await scanStop(true);   // never search and download at the same time
  const b = { items: msg.items, idx: 0, running: true, finished: false, speed: msg.speed || "slow",
    wait: msg.wait || 10, gap: msg.gap || 0, tabId: old ? old.tabId : null };
  await putBatch(b);
  await nextBook(b);
}
// How many pages of this book are here: in the tab, or put aside.
function keptOf(it, tab) {
  const id = bookId(it.url), list = [...tabImages(tab), ...(id ? tabImages(PARK + id) : [])];
  return new Set(list.filter((i) => !id || bookOf(i) === id).map((i) => pageNo(i.name)).filter(Boolean)).size;
}
const tabThere = async (id) => id != null && !!(await chrome.tabs.get(id).catch(() => null));

// Another book is next in this tab: keep the pages of the unfinished one.
async function putAside(b) {
  const it = b.items && b.items[b.idx];
  if (it && it.status !== "done") await parkBook(bookId(it.url), b.tabId);
}

async function batchPause() {
  const f = await getFill();
  if (f && f.mode === "batch") await fillStop();
  const b = await getBatch();
  if (!b) return;
  b.running = false; delete b.nextAt; delete b.recheckAt;
  const it = b.items[b.idx];
  if (it && !ENDED.includes(it.status) && it.status !== "saving") { it.status = "queued"; delete it.note; it.kept = keptOf(it, b.tabId); }
  await putBatch(b);
  clearProgress();
  if (b.tabId != null) { setNeedYou(b.tabId, false); chrome.tabs.sendMessage(b.tabId, { type: "autoscroll", on: false }).catch(() => {}); }
}

async function batchResume(msg) {
  const b = await getBatch();
  if (!b || (b.running && await tabThere(b.tabId))) return;
  await scanStop(true);
  // The settings on the page now are used from here on.
  if (msg && msg.speed) { b.speed = msg.speed; b.wait = msg.wait || b.wait; b.gap = msg.gap || 0; }
  b.running = true; b.finished = false; delete b.why; delete b.badRow;
  for (const it of b.items) if (it.status === "incomplete" || it.retry) { it.status = "queued"; delete it.again; delete it.retry; }
  await nextBook(b);
}

async function batchStop() {
  const f = await getFill();
  if (f && f.mode === "batch") await fillStop();
  const b = await getBatch();
  if (b && b.tabId != null) { setNeedYou(b.tabId, false); chrome.tabs.sendMessage(b.tabId, { type: "autoscroll", on: false }).catch(() => {}); }
  clearProgress();
  await putBatch(null);
}

// The crawl page finished loading (also after a "checking your browser" page, or a reload): wait, then start.
const pendingStart = new Map();
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== "complete") return;
  await ready;
  const b = await getBatch();
  if (!b || !b.running || b.tabId !== tabId) return;
  const it = b.items[b.idx];
  if (!it || !["loading", "waiting", "pages", "scrolling"].includes(it.status)) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || tab.url === "about:blank") return;
  // Only the address changed (the reader does that) while saving goes on: nothing to do.
  if (["pages", "scrolling"].includes(it.status) && await isBusy(tabId)) return;
  if (isReader(it.url) && /^https?:/.test(tab.url) && !sameBook(tab.url, it.url)) {
    // You clicked a link there, or the site sent us somewhere else (a login page). Never save that
    // under this book's name; leave it alone for two minutes, then open the book again.
    clearTimeout(pendingStart.get(tabId)); pendingStart.delete(tabId);
    it.status = "waiting"; it.startAt = Date.now() + 24 * 3600e3; it.note = AWAY_NOTE; b.recheckAt = Math.max(b.recheckAt || 0, Date.now() + 120000);
    await putBatch(b);
    clearProgress(); watchOn();
    return;
  }
  if (it.note === AWAY_NOTE) { delete it.note; delete b.recheckAt; }
  it.status = "waiting"; it.startAt = Date.now() + b.wait * 1000;
  await putBatch(b);
  clearTimeout(pendingStart.get(tabId));
  pendingStart.set(tabId, setTimeout(() => startScroll(tabId), b.wait * 1000));
});

async function startScroll(tabId) {
  clearTimeout(pendingStart.get(tabId));
  pendingStart.delete(tabId);
  let b = await getBatch();
  if (!b || !b.running || b.tabId !== tabId || !b.items[b.idx] || b.items[b.idx].status !== "waiting") return;
  const { name, url } = b.items[b.idx];
  const r = await chrome.tabs.sendMessage(tabId, { type: "autoscroll", on: true, kind: "batch", speed: b.speed, name, finish: true, reader: isReader(url) })
    .catch(() => ({ ok: false, noPage: true }));
  b = await getBatch();
  if (!b || !b.running || b.tabId !== tabId || !b.items[b.idx] || b.items[b.idx].status !== "waiting") return;
  const it = b.items[b.idx];
  if (r && r.ok) {
    delete it.note; delete it.away; it.tries = 0; it.reopened = 0; delete b.recheckAt;
    if (r.total) it.total = r.total;
    setNeedYou(tabId, false);
    await setItem(b, { status: r.pages ? "pages" : "scrolling" });
    return;
  }
  if (r && r.noAccess) return failCurrent(b, r.error, true);
  if (r && r.limited) {
    // "Too many requests" instead of the book: stay away, then open it again.
    it.note = "⏸ The site asked to slow down. The book opens again in 10 min.";
    it.startAt = Date.now() + 24 * 3600e3; b.recheckAt = Date.now() + 600000;
    return putBatch(b);
  }
  if (r && r.checking) {
    // The site shows its "are you human" page. Only you can pass it: wait as long as it takes.
    it.note = CHECK_NOTE;
    await putBatch(b);
    setNeedYou(tabId, true);
    pendingStart.set(tabId, setTimeout(() => startScroll(tabId), 10000));
    return;
  }
  it.tries = (it.tries || 0) + 1;
  if (r && r.noPage && it.tries >= 6) {
    // The page didn't open at all (site down, no internet): that's not this book's fault,
    // so don't run through the whole list. Open it again after a while, then less and less often.
    const min = [1, 2, 4, 8, 15][Math.min(it.reopened || 0, 4)];
    it.reopened = (it.reopened || 0) + 1; it.tries = 0;
    if (it.reopened <= 14) {
      b.recheckAt = Date.now() + min * 60000;
      it.note = `⏸ The book's page doesn't open (is the site or your internet down?). Trying again in ${min} min.`;
      return putBatch(b);
    }
  }
  // Page not ready yet (still loading): try again a few times.
  await putBatch(b);
  if (it.tries < 24) pendingStart.set(tabId, setTimeout(() => startScroll(tabId), 5000));
  else await failCurrent(b, "the book's page never opened properly" + (r && r.error ? ` (${r.error})` : ""));
}

// Every page had its turn (or auto-scroll reached the end): build and save the ZIP.
async function batchSave(tabId, msg) {
  const b = await getBatch();
  const it = b.items[b.idx];
  const chk = pageCheck(msg.expected, tabId);
  // Scrolled book with a few pages skipped: go back for them before saving.
  // (Not when most of the book is missing – then the site is probably refusing.)
  if (chk.incomplete && !msg.pages && !msg.filled && chk.all.length <= Math.max(60, chk.expected * 0.25)) {
    it.status = "filling"; it.error = `going back for ${chk.all.length} skipped page${chk.all.length > 1 ? "s" : ""}`;
    await putBatch(b);
    await fillStart({ mode: "batch", tabId, url: it.url, missing: chk.all, expected: chk.expected, title: msg.title, key: it.key,
      wait: Math.min(15, Math.max(5, b.wait || 6)) });
    return { filling: true, count: chk.all.length };
  }
  if (chk.expected) { it.total = chk.expected; await saveCount(it.key, chk.expected); }   // remember the book's page count
  if (chk.incomplete) {
    // Never saved as if it were complete. The pages that did load are kept.
    const few = chk.all.slice(0, 12).join(", ") + (chk.all.length > 12 ? ", …" : "");
    it.status = "incomplete"; it.kept = chk.got;
    it.error = `${chk.got} of ${chk.expected} pages; would not load: ${few}` + (msg.why ? ` (${msg.why})` : "");
    delete b.badRow;
    if (msg.pages) {
      // The other pages of this book did load, so the site is fine: put this book aside,
      // go on with the next one, and try these pages again at the end.
      await parkBook(bookId(it.url), tabId);
      await nextBookSoon(b);
    } else {
      // Scrolling: often the server started refusing. Stop and wait for Start.
      b.running = false;
      await putBatch(b);
    }
    return { ...chk, all: undefined, batch: true };
  }
  it.pages = chk.expected ? `${chk.got}/${chk.expected} pages` : `${chk.got} pages (total not known)`;
  delete it.error; delete it.note; delete b.badRow;
  await setItem(b, { status: "saving" });
  clearProgress();
  const t = await openSavePage(tabId, { batch: "1", title: msg.title || "", name: it.name || "", expected: String(chk.expected || 0) });
  const now = await getBatch();
  if (now && now.items[now.idx] && now.items[now.idx].status === "saving") { now.saveTab = t.id; await putBatch(now); }
  return { ok: true, saving: true };
}

// You want the pages of an incomplete book as they are. The ZIP's name says it's
// incomplete, and the pages stay here, so Start can still get the missing ones.
async function batchSaveKept(key) {
  const b = await getBatch(), it = b && b.items.find((i) => i.key === key && i.status === "incomplete");
  if (!it) return { ok: false };
  const id = bookId(it.url), tab = images.some((i) => i.tab === PARK + id) ? PARK + id : b.tabId;
  const n = new Set(tabImages(tab).map((i) => pageNo(i.name)).filter(Boolean)).size;
  if (!n) return { ok: false, error: "Its pages aren't kept any more. Press Start to get them again." };
  await openSavePage(tab, { keep: "1", name: it.name || id, mark: `(incomplete, ${n} of ${it.total || "unknown"} pages)` });
  return { ok: true };
}

// download.html reports back when the ZIP is written (or failed).
async function batchItemDone(msg) {
  const b = await getBatch();
  if (!b || !b.items[b.idx] || b.items[b.idx].status !== "saving") return;
  const it = b.items[b.idx];
  delete b.saveTab;
  if (msg.ok) {
    it.status = "done"; it.file = msg.file || "";
    const { batchDone } = await chrome.storage.local.get({ batchDone: [] });
    if (!batchDone.includes(it.key)) batchDone.push(it.key);
    await chrome.storage.local.set({ batchDone });
    await dropBook(bookId(it.url));
  } else {
    it.status = "failed"; it.retry = true; it.error = msg.error || "could not save";
    if (b.tabId != null) await parkBook(bookId(it.url), b.tabId);   // its pages are kept for another try
  }
  if (b.running) await nextBookSoon(b); else await putBatch(b);
}

// This book can't go on now: keep what it has and take the next one. (onlyThis: it's clearly
// this book. Otherwise, when the next book fails too, it's the site: pause instead of
// running through the whole list for nothing.)
async function failCurrent(b, error, onlyThis) {
  const it = b.items[b.idx];
  if (b.tabId != null) {
    setNeedYou(b.tabId, false);
    chrome.tabs.sendMessage(b.tabId, { type: "autoscroll", on: false }).catch(() => {});
    onlyThis ? await clearTab(b.tabId) : await parkBook(bookId(it.url), b.tabId);
  }
  it.kept = keptOf(it, b.tabId);
  it.status = it.kept ? "incomplete" : "failed"; it.error = error;
  delete it.note; delete it.away; delete it.refused; delete b.recheckAt;
  if (!onlyThis) { it.retry = true; b.badRow = (b.badRow || 0) + 1; }
  clearProgress();
  if (!b.running) return putBatch(b);
  if ((b.badRow || 0) >= 2) {
    b.running = false; delete b.badRow;
    b.why = "Paused – two books in a row would not go on. Is the site down, or does it refuse? Open a book there yourself to see, and press Start later. Status";
    return putBatch(b);
  }
  await nextBookSoon(b);
}

// If you close the crawl tab, the run pauses instead of failing every book.
// Its pages were kept (parkBook), so Start goes on from there in a new tab.
async function batchTabClosed(tabId) {
  const b = await getBatch();
  if (!b) return;
  if (b.saveTab === tabId && b.items[b.idx] && b.items[b.idx].status === "saving") {
    // The page that writes the ZIP was closed before it was done: open it again, once.
    const it = b.items[b.idx];
    if (it.savedAgain || b.tabId == null) return batchItemDone({ ok: false, error: "the page that saves the ZIP was closed" });
    it.savedAgain = true;
    const t = await openSavePage(b.tabId, { batch: "1", title: "", name: it.name || "", expected: String(it.total || 0) });
    b.saveTab = t.id;
    return putBatch(b);
  }
  if (b.tabId !== tabId) return;
  b.tabId = null;
  await putBatch(b);
  if (b.running) await batchPause();
}

// Load the crawl tab's book again (after a check, a crash or an update); it goes on where it was.
async function reopenBatch(b) {
  const it = b.items[b.idx];
  delete b.recheckAt;
  if (!it || ENDED.includes(it.status)) return nextBook(b);
  if (it.status === "saving") return;
  if (!(await tabThere(b.tabId))) return openCurrent(b);
  if (it.note === AWAY_NOTE) {
    it.away = (it.away || 0) + 1;
    if (it.away > 5) return failCurrent(b, "another page keeps opening instead of the book");
  }
  it.status = "loading"; it.startedAt = Date.now();
  await putBatch(b);
  await adoptBook(bookId(it.url), b.tabId);          // its pages were put aside if another book was opened here
  await chrome.tabs.update(b.tabId, { url: it.url });
}
