// Batch crawl engine (loaded by background.js).
const MAX_MINUTES_PER_BOOK = 90;

async function getBatch() { return (await chrome.storage.local.get({ batch: null })).batch; }
async function putBatch(b) { await chrome.storage.local.set({ batch: b }); }
async function batchOwns(tabId) { const b = await getBatch(); return !!(b && b.running && b.tabId === tabId); }

async function setItem(b, patch) {
  Object.assign(b.items[b.idx], patch);
  await putBatch(b);
}

async function prepareCollector() {
  // Fresh, empty collection for each book; collect from every site.
  enabled = true; siteOnly = "";
  images = []; seen = new Set();
  await chrome.storage.local.set({ enabled, siteOnly, images, zipName: "" });
  await DB.clear().catch(() => {});
  updateBadge();
  broadcastState();
}

async function openCurrent(b) {
  await prepareCollector();
  const it = b.items[b.idx];
  it.status = "loading"; it.startedAt = Date.now(); it.tries = 0; delete it.error;
  let tab = null;
  if (b.tabId != null) tab = await chrome.tabs.get(b.tabId).catch(() => null);
  if (tab) {
    await chrome.tabs.update(tab.id, { url: it.url, active: true });
  } else {
    const win = await chrome.windows.create({ url: it.url, focused: true, state: "normal" });
    b.tabId = win.tabs[0].id;
  }
  await putBatch(b);
}

async function nextBook(b) {
  // Move to the next book that isn't done yet.
  while (b.idx < b.items.length && ["done", "failed", "skipped"].includes(b.items[b.idx].status)) b.idx++;
  if (b.idx >= b.items.length) {
    b.running = false; b.finished = true;
    await putBatch(b);
    chrome.alarms.clear("batchWatchdog");
    return;
  }
  await openCurrent(b);
}

async function batchStart(msg) {
  const old = await getBatch();
  if (old && old.running) return;
  const b = { items: msg.items, idx: 0, running: true, finished: false, speed: msg.speed || "slow",
    wait: msg.wait || 10, gap: msg.gap || 0, tabId: null };
  await putBatch(b);
  chrome.alarms.create("batchWatchdog", { periodInMinutes: 1 });
  await nextBook(b);
}

async function batchPause() {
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
  b.running = true; b.finished = false;
  chrome.alarms.create("batchWatchdog", { periodInMinutes: 1 });
  await nextBook(b);
}

async function batchStop() {
  const b = await getBatch();
  if (b && b.tabId != null) chrome.tabs.sendMessage(b.tabId, { type: "autoscroll", on: false }).catch(() => {});
  chrome.alarms.clear("batchWatchdog");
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
  await setItem(b, { status: "saving" });
  const { skipSmall } = await chrome.storage.local.get({ skipSmall: false });
  const q = new URLSearchParams({ skipSmall: skipSmall ? "1" : "0", auto: "1", batch: "1",
    title: msg.title || "", name: it.name || "" });
  chrome.tabs.create({ url: chrome.runtime.getURL("download.html?" + q), active: false });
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

// Safety net: a book that takes far too long is skipped.
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== "batchWatchdog") return;
  const b = await getBatch();
  if (!b || !b.running) return;
  const it = b.items[b.idx];
  if (it && it.startedAt && Date.now() - it.startedAt > MAX_MINUTES_PER_BOOK * 60000 && it.status !== "saving") {
    await failCurrent(b, `took longer than ${MAX_MINUTES_PER_BOOK} minutes`);
  }
});

// If you close the crawl window, the run pauses instead of failing every book.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const b = await getBatch();
  if (!b || b.tabId !== tabId) return;
  b.tabId = null;
  await putBatch(b);
  if (b.running) await batchPause();
});
