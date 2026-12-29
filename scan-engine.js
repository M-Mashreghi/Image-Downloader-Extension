// Deep search (loaded by background.js): opens each chosen book in one tab,
// reads how many pages it has, and remembers it. Nothing is downloaded.
// It goes one book at a time, with a pause between books, and stops and waits
// whenever the site shows a "checking your browser" or rate-limit page.

let scanTabId = null;       // images from this tab are never collected
const scanTimers = new Map();

async function getScan() { return (await chrome.storage.local.get({ scan: null })).scan; }
async function putScan(s) {
  scanTabId = s && s.running ? s.tabId : null;
  await chrome.storage.local.set({ scan: s });
}
chrome.storage.local.get({ scan: null }).then((st) => { scanTabId = st.scan && st.scan.running ? st.scan.tabId : null; });

async function saveCount(key, n) {
  const { pageCounts } = await chrome.storage.local.get({ pageCounts: {} });
  pageCounts[key] = n;
  await chrome.storage.local.set({ pageCounts });
}

async function scanOpen(s) {
  delete s.nextAt;
  if (s.idx >= s.items.length) { s.running = false; s.finished = true; s.note = ""; await putScan(s); return; }
  const it = s.items[s.idx];
  s.note = ""; s.tries = 0;
  let tab = s.tabId != null ? await chrome.tabs.get(s.tabId).catch(() => null) : null;
  if (tab) await chrome.tabs.update(tab.id, { url: it.url });
  else s.tabId = (await chrome.tabs.create({ url: it.url, active: true })).id;
  await putScan(s);
}

async function scanStart(msg) {
  const b = await getBatch();
  if (b && b.running) return { error: "Pause the download crawl first." };
  const old = await getScan();
  if (old && old.running) return { ok: true };
  const s = { items: msg.items, idx: 0, running: true, finished: false, gap: msg.gap || 0, tabId: old && old.tabId, found: 0, unknown: 0 };
  await scanOpen(s);
  return { ok: true };
}
async function scanResume() {
  const s = await getScan();
  if (!s || s.running || s.finished) return;
  s.running = true;
  await scanOpen(s);
}
async function scanStop(keep) {
  const s = await getScan();
  for (const t of scanTimers.values()) clearTimeout(t);
  scanTimers.clear();
  if (!s) return;
  s.running = false; s.note = "";
  await putScan(keep ? s : null);
}

chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== "complete") return;
  const s = await getScan();
  if (!s || !s.running || s.tabId !== tabId) return;
  clearTimeout(scanTimers.get(tabId));
  scanTimers.set(tabId, setTimeout(() => scanAsk(tabId), 3000));
});

async function scanAsk(tabId) {
  const s = await getScan();
  if (!s || !s.running || s.tabId !== tabId || s.nextAt) return;   // nextAt: already counted, pausing
  const it = s.items[s.idx];
  const r = await chrome.tabs.sendMessage(tabId, { type: "pageCount" }).catch(() => null);
  if (r && r.checking) {
    // The site is checking us or limiting requests: stop here and wait.
    s.note = "⏸ Waiting – the site is checking or limiting requests. It goes on by itself when the page is back.";
    await putScan(s);
    scanTimers.set(tabId, setTimeout(() => scanAsk(tabId), 10000));
    return;
  }
  if (!(r && r.total) && (s.tries || 0) < 4) {
    s.tries = (s.tries || 0) + 1;
    await putScan(s);
    scanTimers.set(tabId, setTimeout(() => scanAsk(tabId), 3000));
    return;
  }
  const n = r && r.total ? r.total : "?";
  await saveCount(it.key, n);
  n === "?" ? s.unknown++ : s.found++;
  s.idx++;
  // (Also checked by the watch timer: the service worker may sleep during a long pause.)
  s.nextAt = Date.now() + (s.gap || 0) * 1000;
  await putScan(s);
  watchOn();
  scanTimers.set(tabId, setTimeout(async () => {
    const cur = await getScan();
    if (cur && cur.running && cur.nextAt) scanOpen(cur);
  }, (s.gap || 0) * 1000));
}

async function scanTabClosed(tabId) {
  const s = await getScan();
  if (!s || s.tabId !== tabId) return;
  s.tabId = null; s.running = false; s.note = "";
  await putScan(s);   // paused; Start search continues
}
