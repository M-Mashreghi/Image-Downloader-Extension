// Missing pages (loaded by background.js). Used by:
//  - Repair, for a ZIP in your folder that has missing pages;
//  - the batch crawl of a book that was scrolled, before saving it, when a few pages were skipped.
//
// HathiTrust books: the book is opened once and only the missing pages are asked
// for, one by one (reader.js). Other readers: the book is opened at each missing
// page (…&seq=N) so the reader loads that page and the collector picks it up.

const fillTimers = new Map();
async function getFill() { return (await chrome.storage.local.get({ fill: null })).fill; }
async function putFill(f) {
  if (f && f.mode === "repair") onlyTabId = f.running ? f.tabId : null;
  await chrome.storage.local.set({ fill: f });
}
async function fillOwns(tabId) { const f = await getFill(); return !!(f && f.running && f.tabId === tabId); }

function seqUrl(url, n) {
  try {
    const u = new URL(url);
    u.searchParams.set("seq", String(n));
    return u.href;
  } catch { return url; }
}

// Start filling. opts: { mode, url, missing:[...], tabId?, key, name, path, expected, title, wait, speed }
async function fillStart(opts) {
  const { way } = await chrome.storage.local.get({ way: "pages" });
  const f = { ...opts, running: true, done: false, tried: [], fails: 0, note: "", cur: null,
    way: opts.mode === "repair" && way !== "scroll" && isReader(opts.url) ? "pages" : "open" };
  if (f.mode === "repair") {
    // Reuse the repair tab if it's still open. Pages of this book from a stopped repair are kept.
    const { repairTab } = await chrome.storage.session.get({ repairTab: null });
    f.tabId = (await crawlTab(f.tabId != null ? f.tabId : repairTab)).id;
    await chrome.storage.session.set({ repairTab: f.tabId });
    await putFill(f);
    await prepareCollector();
    await adoptBook(bookId(f.url), f.tabId);
  }
  clearProgress();
  if (f.way === "pages") {
    f.status = `Opening the book for ${f.missing.length} missing page${f.missing.length > 1 ? "s" : ""}…`;
    await putFill(f);
    watchOn();
    await chrome.tabs.update(f.tabId, { url: f.url });
    return;
  }
  await putFill(f);
  await fillNext(f);
}

// ---- Page by page (HathiTrust) ----
async function fillStartPages(tabId) {
  clearTimeout(fillTimers.get(tabId));
  fillTimers.delete(tabId);
  let f = await getFill();
  if (!f || !f.running || f.tabId !== tabId || f.way !== "pages" || f.started) return;
  const r = await chrome.tabs.sendMessage(tabId, { type: "autoscroll", on: true, kind: "repair", speed: f.speed, only: f.missing, reader: true })
    .catch(() => ({ ok: false }));
  f = await getFill();
  if (!f || !f.running || f.tabId !== tabId || f.started) return;
  if (r && r.ok) {
    f.started = true; f.note = ""; f.waits = 0; delete f.away; delete f.recheckAt;
    f.status = `Loading ${f.missing.length} missing page${f.missing.length > 1 ? "s" : ""}…`;
    setNeedYou(tabId, false);
    return putFill(f);
  }
  if (r && r.noAccess) return fillStop(false, r.error);
  if (r && r.limited) { f.note = "⏸ The site asked to slow down. The book opens again in 10 min."; f.startAt = 0; f.recheckAt = Date.now() + 600000; return putFill(f); }
  if (r && r.checking) { f.note = CHECK_NOTE.replace("crawl", "repair"); setNeedYou(tabId, true); }
  else if ((f.waits = (f.waits || 0) + 1) > 24) {
    f.running = false; f.done = true; f.stillMissing = f.missing;
    f.status = "The book's page didn't open. Try again later.";
    return putFill(f);
  }
  await putFill(f);
  fillTimers.set(tabId, setTimeout(() => fillStartPages(tabId), r && r.checking ? 10000 : 5000));
}
async function reopenFill(f) {
  if (f.way !== "pages") { if (f.cur != null) await chrome.tabs.update(f.tabId, { url: seqUrl(f.url, f.cur) }).catch(() => {}); return; }
  if (f.note === AWAY_NOTE.replace("crawl", "repair")) {
    f.away = (f.away || 0) + 1;
    if (f.away > 5) return fillStop(false, "Stopped: another page keeps opening instead of the book.");
  }
  delete f.recheckAt; f.started = false; f.startAt = 0; f.note = "";
  await putFill(f);
  await adoptBook(bookId(f.url), f.tabId);
  await chrome.tabs.update(f.tabId, { url: f.url }).catch(() => {});
}
// The page says the missing pages had their turn.
async function repairPagesEnd(tabId, msg) {
  const f = await getFill();
  if (!f || !f.running || f.tabId !== tabId) return;
  const have = pagesIn(tabId);
  f.why = msg.why || "";
  await fillFinish(f, f.missing.filter((n) => !have.has(n)));
}

// ---- Opening the book at each missing page (other readers) ----
async function fillNext(f) {
  const have = pagesIn(f.tabId);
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
  await ready;
  const f = await getFill();
  if (!f || !f.running || f.tabId !== tabId) return;
  if (f.way === "pages") {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || !/^https?:/.test(tab.url || "")) return;
    if (f.started && await isBusy(tabId)) return;          // only the address changed
    if (!sameBook(tab.url, f.url)) {
      // Another page was opened there: never take its pages for this book's. Go back in two minutes.
      clearTimeout(fillTimers.get(tabId)); fillTimers.delete(tabId);
      f.started = false; f.startAt = 0; f.note = AWAY_NOTE.replace("crawl", "repair"); f.recheckAt = Math.max(f.recheckAt || 0, Date.now() + 120000);
      await putFill(f);
      clearProgress(); watchOn();
      return;
    }
    if (f.note === AWAY_NOTE.replace("crawl", "repair")) { f.note = ""; delete f.recheckAt; }
    f.started = false; f.startAt = Date.now() + (f.wait || 6) * 1000;
    await putFill(f);
    clearTimeout(fillTimers.get(tabId));
    fillTimers.set(tabId, setTimeout(() => fillStartPages(tabId), (f.wait || 6) * 1000));
    return;
  }
  if (f.cur == null) return;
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
  if (!pagesIn(tabId).has(f.cur)) {
    // Give the page a little more time once, then count it as a failure.
    if ((f.waits || 0) < 1) { f.waits = 1; await putFill(f); fillTimers.set(tabId, setTimeout(() => fillCheck(tabId), 5000)); return; }
    f.fails++;
  } else f.fails = 0;
  await putFill(f);
  await fillNext(f);
}

async function fillFinish(f, left) {
  f.running = false; f.done = true; f.cur = null; f.note = "";
  f.stillMissing = left;
  f.status = left.length ? `${f.missing.length - left.length} of ${f.missing.length} missing pages loaded; still missing: ${left.slice(0, 15).join(", ")}${left.length > 15 ? ", …" : ""}` +
    (f.why ? ` (${f.why})` : "") + (f.fails >= 6 ? " (stopped: several pages in a row would not load – the site may be refusing)" : "")
    : `All ${f.missing.length} missing pages loaded.`;
  await putFill(f);
  clearProgress();
  if (f.mode === "batch") {
    const b = await getBatch();
    if (b && b.running && b.tabId === f.tabId) await batchSave(f.tabId, { expected: f.expected, title: f.title, filled: true });
    await putFill(null);
  }
}

async function fillStop(browserStarted, status) {
  for (const t of fillTimers.values()) clearTimeout(t);
  fillTimers.clear();
  const f = await getFill();
  if (!f || !f.running) return;
  if (!browserStarted && f.tabId != null) { setNeedYou(f.tabId, false); chrome.tabs.sendMessage(f.tabId, { type: "autoscroll", on: false }).catch(() => {}); }
  const have = browserStarted ? new Set() : pagesIn(f.tabId);
  f.running = false; f.done = true; f.started = false; f.stopped = true; delete f.recheckAt; f.note = "";
  f.stillMissing = f.missing.filter((n) => !have.has(n));
  f.status = status || (f.stillMissing.length < f.missing.length ? `Stopped. ${f.missing.length - f.stillMissing.length} of ${f.missing.length} missing pages were loaded.` : "Stopped.");
  if (browserStarted) f.tabId = null;
  clearProgress();
  await putFill(f);
}
async function fillTabClosed(tabId) {
  const f = await getFill();
  if (!f || f.tabId !== tabId) return;
  if (f.running) { f.running = false; f.done = true; f.started = false; f.stopped = true; f.stillMissing = f.missing; f.status = "The tab was closed. Press Repair again to go on; the pages it had are kept."; clearProgress(); }
  f.tabId = null;
  await putFill(f);
}

// Missing pages the repair loaded, for the Batch page to add to the ZIP: from the repair
// tab, or put aside when that tab was closed or used for something else. Only this book's.
async function fillImagesFor(pages) {
  const f = await getFill();
  if (!f) return { images: [] };
  const id = bookId(f.url), want = new Set(pages), out = new Map();
  for (const i of [...(f.tabId != null ? tabImages(f.tabId) : []), ...(id ? tabImages(PARK + id) : [])]) {
    const n = pageNo(i.name);
    if (want.has(n) && !out.has(n) && (!id || !bookOf(i) || bookOf(i) === id)) out.set(n, i);
  }
  return { tabId: f.tabId, book: id, images: [...out.values()] };
}
