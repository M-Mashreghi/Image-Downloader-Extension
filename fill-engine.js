// Fill in missing pages (loaded by background.js).
// Opens the book at each missing page (…&seq=N) in one tab so the reader loads
// that page, and the collector picks it up. Used by:
//  - the batch crawl, before saving a book that has a few skipped pages;
//  - Repair, for a ZIP in your folder that has missing pages.
// It waits whenever the site shows a "checking your browser" / limit page, and
// gives up after several pages in a row don't load (the site is likely refusing).

const fillTimers = new Map();
async function getFill() { return (await chrome.storage.local.get({ fill: null })).fill; }
async function putFill(f) {
  if (f && f.mode === "repair") onlyTabId = f.running ? f.tabId : null;
  await chrome.storage.local.set({ fill: f });
}

function collectedPages(tab) {
  const have = new Set();
  for (const i of tabImages(tab)) { const m = (i.name || "").match(/^caption(\d+)$/); if (m) have.add(+m[1]); }
  return have;
}

function seqUrl(url, n) {
  try {
    const u = new URL(url);
    u.searchParams.set("seq", String(n));
    return u.href;
  } catch { return url; }
}

// Start filling. opts: { mode, url, missing:[...], tabId?, key, name, path, expected, title, wait }
async function fillStart(opts) {
  const f = { ...opts, running: true, done: false, tried: [], fails: 0, note: "", cur: null };
  if (f.mode === "repair") {
    // Reuse the repair tab if it's still open; its collection starts empty.
    let tab = f.tabId != null ? await chrome.tabs.get(f.tabId).catch(() => null) : null;
    if (!tab) f.tabId = (await chrome.tabs.create({ url: "about:blank", active: true })).id;
    await prepareCollector(f.tabId);
  }
  await putFill(f);
  await fillNext(f);
}

async function fillNext(f) {
  const have = collectedPages(f.tabId);
  const left = f.missing.filter((n) => !have.has(n));
  const n = left.find((x) => !f.tried.includes(x));
  // Several pages in a row would not load: the site is probably refusing. Stop.
  if (n == null || f.fails >= 6) return fillFinish(f, left);
  f.cur = n; f.tried.push(n); f.waits = 0; f.note = "";
  f.status = `Loading missing page ${n} (${f.missing.length - left.length} of ${f.missing.length} found so far)`;
  await putFill(f);
  await chrome.tabs.update(f.tabId, { url: seqUrl(f.url, n) }).catch(async () => {
    f.running = false; f.done = true; f.status = "The tab was closed."; await putFill(f);
  });
}

chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== "complete") return;
  const f = await getFill();
  if (!f || !f.running || f.tabId !== tabId || f.cur == null) return;
  clearTimeout(fillTimers.get(tabId));
  fillTimers.set(tabId, setTimeout(() => fillCheck(tabId), (f.wait || 6) * 1000));
});

async function fillCheck(tabId) {
  const f = await getFill();
  if (!f || !f.running || f.tabId !== tabId) return;
  const r = await chrome.tabs.sendMessage(tabId, { type: "pageCount" }).catch(() => null);
  if (r && r.checking) {
    f.note = "⏸ Waiting – the site is checking or limiting requests.";
    await putFill(f);
    fillTimers.set(tabId, setTimeout(() => fillCheck(tabId), 10000));
    return;
  }
  f.note = "";
  if (!collectedPages(tabId).has(f.cur)) {
    // Give the page a little more time once, then count it as a failure.
    if ((f.waits || 0) < 1) { f.waits = 1; await putFill(f); fillTimers.set(tabId, setTimeout(() => fillCheck(tabId), 5000)); return; }
    f.fails++;
  } else f.fails = 0;
  await putFill(f);
  await fillNext(f);
}

async function fillFinish(f, left) {
  f.running = false; f.done = true; f.cur = null;
  f.stillMissing = left;
  f.status = left.length ? `${f.missing.length - left.length} of ${f.missing.length} missing pages loaded; still missing: ${left.slice(0, 15).join(", ")}${left.length > 15 ? ", …" : ""}` +
    (f.fails >= 6 ? " (stopped: several pages in a row would not load – the site may be refusing)" : "")
    : `All ${f.missing.length} missing pages loaded.`;
  await putFill(f);
  if (f.mode === "batch") {
    const b = await getBatch();
    if (b && b.running && b.tabId === f.tabId) await batchSave(f.tabId, { expected: f.expected, title: f.title, filled: true });
    await putFill(null);
  }
}

async function fillStop() {
  for (const t of fillTimers.values()) clearTimeout(t);
  fillTimers.clear();
  const f = await getFill();
  if (f && f.running) { f.running = false; f.done = true; f.status = "Stopped."; f.stillMissing = f.missing; await putFill(f); }
}

// Missing pages the repair loaded (from the repair tab only), for the Batch page to add to the ZIP.
async function fillImagesFor(pages) {
  const f = await getFill();
  if (!f || f.tabId == null) return { images: [] };
  const want = new Set(pages);
  return { tabId: f.tabId, images: tabImages(f.tabId).filter((i) => { const m = (i.name || "").match(/^caption(\d+)$/); return m && want.has(+m[1]); }) };
}
