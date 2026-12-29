// Batch crawl engine (loaded by background.js).

async function getBatch() { return (await chrome.storage.local.get({ batch: null })).batch; }
async function putBatch(b) {
  onlyTabId = b && b.running ? b.tabId : null;   // other tabs are ignored while crawling
  await chrome.storage.local.set({ batch: b });
}
async function batchOwns(tabId) { const b = await getBatch(); return !!(b && b.running && b.tabId === tabId); }

async function setItem(b, patch) {
  Object.assign(b.items[b.idx], patch);
  await putBatch(b);
}

async function prepareCollector(tab) {
  // Collecting on, from every site; the crawl tab starts with an empty collection.
  enabled = true; siteOnly = "";
  await chrome.storage.local.set({ enabled, siteOnly, zipName: "" });
  if (tab != null) await clearTab(tab);
  updateBadge();
  broadcastState();
}

async function openCurrent(b) {
  await prepareCollector(b.tabId);
  const it = b.items[b.idx];
  it.status = "loading"; it.startedAt = Date.now(); it.tries = 0; delete it.error;
  let tab = null;
  if (b.tabId != null) tab = await chrome.tabs.get(b.tabId).catch(() => null);
  if (tab) {
    await chrome.tabs.update(tab.id, { url: it.url, active: true });
  } else {
    // A new tab in the current window (not a new window).
    const t = await chrome.tabs.create({ url: it.url, active: true });
    b.tabId = t.id;
    onlyTabId = t.id;
  }
  await putBatch(b);
}

async function nextBook(b) {
  // Move to the next book that isn't done yet.
  while (b.idx < b.items.length && ["done", "failed", "skipped"].includes(b.items[b.idx].status)) b.idx++;
  if (b.idx >= b.items.length) {
    b.running = false; b.finished = true;
    await putBatch(b);
    return;
  }
  await openCurrent(b);
}

async function batchStart(msg) {
  const old = await getBatch();
  if (old && old.running) return;
  await scanStop(true);   // never search and download at the same time
  const b = { items: msg.items, idx: 0, running: true, finished: false, speed: msg.speed || "slow",
    wait: msg.wait || 10, gap: msg.gap || 0, tabId: null };
  await putBatch(b);
  await nextBook(b);
}

async function batchPause() {
  await fillStop();
  const b = await getBatch();
  if (!b) return;
  b.running = false;
  if (b.items[b.idx] && !["done", "failed"].includes(b.items[b.idx].status)) b.items[b.idx].status = "queued";
  await putBatch(b);
  if (b.tabId != null) chrome.tabs.sendMessage(b.tabId, { type: "autoscroll", on: false }).catch(() => {});
}

async function batchResume() {
  const b = await getBatch();
  if (!b || b.running) return;
  await scanStop(true);
  b.running = true; b.finished = false;
  await nextBook(b);
}

async function batchStop() {
  await fillStop();
  const b = await getBatch();
  if (b && b.tabId != null) chrome.tabs.sendMessage(b.tabId, { type: "autoscroll", on: false }).catch(() => {});
  await putBatch(null);
}

// The crawl page finished loading (also after a "checking your browser" page): wait, then scroll.
const pendingStart = new Map();
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== "complete") return;
  const b = await getBatch();
  if (!b || !b.running || b.tabId !== tabId) return;
  const it = b.items[b.idx];
  if (!it || !["loading", "waiting"].includes(it.status)) return;
  it.status = "waiting";
  await putBatch(b);
  clearTimeout(pendingStart.get(tabId));
  pendingStart.set(tabId, setTimeout(() => startScroll(tabId), b.wait * 1000));
});

async function startScroll(tabId) {
  const b = await getBatch();
  if (!b || !b.running || b.tabId !== tabId) return;
  const it = b.items[b.idx];
  if (!it || it.status !== "waiting") return;
  const r = await chrome.tabs.sendMessage(tabId, { type: "autoscroll", on: true, speed: b.speed, name: it.name, finish: true })
    .catch((e) => ({ ok: false, error: e.message }));
  if (r && r.ok) { await setItem(b, { status: "scrolling" }); return; }
  // Page not ready yet (still loading / bot check): try again a few times.
  it.tries = (it.tries || 0) + 1;
  await putBatch(b);
  if (it.tries < 24) pendingStart.set(tabId, setTimeout(() => startScroll(tabId), 5000));
  else await failCurrent(b, "page never became scrollable" + (r && r.error ? ` (${r.error})` : ""));
}

// Auto-scroll reached the end in the crawl tab: build and save the ZIP.
async function batchSave(tabId, msg) {
  const b = await getBatch();
  const it = b.items[b.idx];
  const chk = pageCheck(msg.expected, tabId);
  // A few pages were skipped while scrolling: go back for them before saving.
  // (Not when most of the book is missing – then the site is probably refusing.)
  if (chk.incomplete && !msg.filled && chk.all.length <= Math.max(60, chk.expected * 0.25)) {
    it.status = "filling"; it.error = `going back for ${chk.all.length} skipped page${chk.all.length > 1 ? "s" : ""}`;
    await putBatch(b);
    await fillStart({ mode: "batch", tabId, url: it.url, missing: chk.all, expected: chk.expected, title: msg.title, key: it.key,
      wait: Math.min(15, Math.max(5, b.wait || 6)) });
    return { filling: true, count: chk.all.length };
  }
  if (chk.incomplete) {
    // Not every page loaded (often the server started refusing): don't save,
    // stop the batch and wait. Start redoes this same book from page 1.
    it.status = "incomplete";
    it.error = `only ${chk.got} of ${chk.expected} pages loaded` + (chk.missing.length ? ` (missing ${chk.missing.join(", ")}${chk.got + chk.missing.length < chk.expected ? ", …" : ""})` : "");
    b.running = false;
    await putBatch(b);
    return { ...chk, all: undefined, batch: true };
  }
  if (chk.expected) await saveCount(it.key, chk.expected);   // remember the book's page count
  it.pages = chk.expected ? `${chk.got}/${chk.expected} pages` : `${chk.got} pages (total not known)`;
  delete it.error;
  await setItem(b, { status: "saving" });
  const { skipSmall } = await chrome.storage.local.get({ skipSmall: false });
  const q = new URLSearchParams({ skipSmall: skipSmall ? "1" : "0", auto: "1", batch: "1", tab: String(tabId),
    title: msg.title || "", name: it.name || "" });
  chrome.tabs.create({ url: chrome.runtime.getURL("download.html?" + q), active: false });
  return { ok: true };
}

// download.html reports back when the ZIP is written (or failed).
async function batchItemDone(msg) {
  const b = await getBatch();
  if (!b || !b.items[b.idx]) return;
  const it = b.items[b.idx];
  if (msg.ok) {
    it.status = "done"; it.file = msg.file || "";
    const { batchDone } = await chrome.storage.local.get({ batchDone: [] });
    if (!batchDone.includes(it.key)) batchDone.push(it.key);
    await chrome.storage.local.set({ batchDone });
  } else {
    it.status = "failed"; it.error = msg.error || "could not save";
  }
  b.idx++;
  await putBatch(b);
  if (!b.running) return;
  setTimeout(async () => { const cur = await getBatch(); if (cur && cur.running) nextBook(cur); }, (b.gap || 0) * 1000);
}

async function failCurrent(b, error) {
  if (b.tabId != null) chrome.tabs.sendMessage(b.tabId, { type: "autoscroll", on: false }).catch(() => {});
  b.items[b.idx].status = "failed";
  b.items[b.idx].error = error;
  b.idx++;
  await putBatch(b);
  if (b.running) await nextBook(b);
}

// If you close the crawl tab, the run pauses instead of failing every book.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const b = await getBatch();
  if (!b || b.tabId !== tabId) return;
  b.tabId = null;
  await putBatch(b);
  if (b.running) await batchPause();
});
