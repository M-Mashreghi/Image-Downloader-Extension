// Keeps an eye on a running crawl or repair (loaded by background.js):
//  - shows how far it is;
//  - when the site wants to check that you're human, opens the book again so the
//    check can appear, and waits for you to pass it (it never tries to itself);
//  - goes on after a long pause, a crashed tab or a sleeping service worker.

// ---- How far it is (shown on the Batch page) ----
function noteProgress(tabId, m) {
  const p = { tab: tabId, done: m.done, total: m.total, page: m.page, note: m.note || "", until: m.until || 0, left: m.left || "", at: Date.now() };
  chrome.storage.session.set({ progress: p }).catch(() => {});
}
function clearProgress() { chrome.storage.session.remove("progress").catch(() => {}); }

function setNeedYou(tabId, on) {
  if (on === needYou.has(tabId)) return;
  on ? needYou.add(tabId) : needYou.delete(tabId);
  updateBadge();
  // Makes the window blink in the taskbar if you're in another program (nothing is brought to the front).
  if (on) chrome.tabs.get(tabId).then((t) => chrome.windows.update(t.windowId, { drawAttention: true })).catch(() => {});
}
async function isBusy(tabId) {
  const r = await chrome.tabs.sendMessage(tabId, { type: "autoscrollState" }).catch(() => null);
  return !!(r && r.running);
}

// ---- The site refused a page with its "are you human" check ----
// A picture can't show that check, so open the book again. If the site keeps
// refusing right after the book opened, wait longer and longer before trying again,
// and after about an hour without any new pages leave this book for now.
// kind: "check"   – the site asks if you're human;
//       "refused" – it refuses a page without saying why;
//       "stuck"   – while scrolling, no page loads any more. Opening the book again helps.
const AGAIN = { check: CHECK_NOTE, refused: "⏸ The site refused a page. The book opens again and goes on from there.",
  stuck: "⏸ Pages stopped loading. The book opens again and goes on from there." };
async function needCheck(tabId, kind) {
  const batch = await batchOwns(tabId), fill = !batch && await fillOwns(tabId);
  if (!batch && !fill) return { reopen: false };
  const o = batch ? await getBatch() : await getFill();
  const it = batch ? o.items[o.idx] : o;
  const have = pagesIn(tabId).size;
  // Counted in storage, because the service worker may be restarted during the long waits.
  if (!it.refused || have >= it.refused.have + 10) it.refused = { n: 0, have };
  const n = ++it.refused.n;
  if (n > 6) {
    const why = kind === "stuck" ? "its pages stop loading again and again" : "the site keeps refusing its pages";
    if (batch) await failCurrent(o, why); else await fillStop(false, `Stopped: ${why}. Try again later.`);
    return { reopen: false, gaveUp: true };
  }
  const inSec = [2, 180, 600, 900][Math.min(n - 1, 3)];
  const note = inSec > 5 ? `⏸ The site keeps refusing. Nothing is asked from it for ${Math.round(inSec / 60)} min, then the book opens again.`
    : AGAIN[kind] || CHECK_NOTE;
  o.recheckAt = Date.now() + inSec * 1000;
  it.note = note; if (batch) it.status = "waiting";
  if (batch) it.startAt = o.recheckAt + 3600e3;          // started by the reopening, not by the old timer
  await (batch ? putBatch(o) : putFill(o));
  setNeedYou(tabId, kind === "check");
  watchOn();
  if (inSec <= 5) setTimeout(watch, inSec * 1000 + 200);
  return { reopen: true, inSec };
}

// The page gave up for now (pages stopped loading for hours, or the disk is full).
async function pagesStopped(tabId, why) {
  if (await batchOwns(tabId)) {
    await batchPause();
    const b = await getBatch(), it = b && b.items[b.idx];
    if (it) { it.error = `stopped: ${why}. ${it.kept || 0} pages are kept`; await putBatch(b); }
  } else if (await fillOwns(tabId)) await fillStop(false, `Stopped: ${why}.`);
}

// ---- Every half minute while something runs ----
function watchOn() { chrome.alarms.create("watch", { periodInMinutes: 0.5 }); }
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "watch") watch(); });

const quiet = new Map();      // tab -> how many times in a row it didn't answer
async function watch() {
  await ready;
  const b = await getBatch(), f = await getFill(), s = await getScan();
  if (!(b && b.running) && !(f && f.running) && !(s && s.running)) { chrome.alarms.clear("watch"); return; }
  if (!(await chrome.alarms.get("watch"))) watchOn();
  const now = Date.now();
  if (s && s.running && s.nextAt && now >= s.nextAt + 1000) scanOpen(s);

  if (f && f.running && f.way === "pages") {
    if (f.recheckAt) { if (now >= f.recheckAt) await reopenFill(f); }
    else if (f.started && !(await stillThere(f.tabId))) await reopenFill(f);
    else if (!f.started && f.startAt && now >= f.startAt + 5000 && !fillTimers.has(f.tabId)) await fillStartPages(f.tabId);
  }
  if (!b || !b.running) return;
  const it = b.items[b.idx];
  if (b.nextAt) { if (now >= b.nextAt) await nextBookNow(); return; }
  if (b.recheckAt) { if (now >= b.recheckAt) await reopenBatch(b); return; }
  if (!it || ENDED.includes(it.status) || it.status === "queued") return nextBook(b);
  if (["pages", "scrolling"].includes(it.status)) { if (!(await stillThere(b.tabId))) await reopenBatch(b); return; }
  if (it.status === "waiting" && it.startAt && now >= it.startAt + 5000 && !pendingStart.has(b.tabId)) return startScroll(b.tabId);
  if (it.status === "loading" && now - it.startedAt > 180000) return reopenBatch(b);   // the page never finished loading
}
// Is the tab still saving? Two missed answers in a row (a minute) mean its page is gone (crashed, reloaded).
async function stillThere(tabId) {
  if (await isBusy(tabId)) { quiet.delete(tabId); return true; }
  const n = (quiet.get(tabId) || 0) + 1;
  quiet.set(tabId, n);
  if (n < 2) return true;
  quiet.delete(tabId);
  return false;
}
// After the service worker slept or was restarted, look at once.
ready.then(watch);
