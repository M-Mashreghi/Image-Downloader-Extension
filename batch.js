// Batch crawl page: choose books, then the background worker opens them one by one.
const $ = (id) => document.getElementById(id);

// Same file names as Moody's Volume Navigator.
const partOf = (r) => {
  let e = String(r[4] || "").replace(/yr\./gi, "").replace(/(\d{4})V(\d)/g, "$1 v$2")
    .replace(/(1[89]\d\d)(\s*[-/]\s*\d{2,4})?/g, "").replace(/^[\s:;,.\-()]+|[\s:;,.\-()]+$/g, "");
  if (!e) return "";
  if (/^\d+$/.test(e)) e = "part " + e;
  return " - " + e;
};
const nameOf = (r) => (r[1] + " - " + r[5] + partOf(r) + " - " + r[3]).replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();

// Always start at the first page of the book.
function firstPage(url) {
  // A HathiTrust "permanent link" leads to the same book.
  url = url.replace(/^https?:\/\/hdl\.handle\.net\/2027\/([^?#\s]+).*$/i, (_, id) => "https://babel.hathitrust.org/cgi/pt?id=" + id);
  try {
    let u = new URL(url);
    if (/hathitrust\.org$/.test(u.hostname) && u.pathname.startsWith("/cgi/pt")) {
      u = new URL(url.replace(/;/g, "&"));            // older links: …pt?id=uc1.b2930652;seq=9
      u.searchParams.set("seq", "1");
      return u.href;
    }
  } catch {}
  return url;
}

const src = () => document.querySelector("input[name=src]:checked").value;
const priorities = () => [...document.querySelectorAll(".pr:checked")].map((c) => +c.value);

function chosenItems() {
  if (src() === "moodys") {
    return MOODYS_ROWS.map((r, i) => ({ r, row: i + 1 }))
      .filter(({ r }) => picked.has(r[3]))
      .map(({ r, row }) => ({ key: r[3], name: nameOf(r), url: firstPage(r[6]), row }));
  }
  return $("custom").value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line, i) => {
    const m = line.match(/(https?:\/\/\S+)/);
    if (!m) return null;
    const name = line.replace(m[1], "").replace(/\t+/g, " ").trim();
    return { key: m[1], name, url: firstPage(m[1]), row: i + 1 };
  }).filter(Boolean);
}

let doneKeys = [];
let pageCounts = {};   // key -> number of pages (or "?"), from deep search
let folderHave = {};   // key -> [zip files found in the checked folder]
// A book counts as downloaded unless every ZIP of it in the folder is incomplete
// (those are downloaded again).
// A book with any ZIP in the folder is never downloaded from the start again:
// incomplete ones are completed with Repair (only the missing pages).
const isDone = (key) => doneKeys.includes(key) || !!(folderHave[key] && folderHave[key].length);
const needsRepair = (key) => { const p = cleanPlan().find((x) => x.key === key); return p && p.fix ? p : null; };
const fEntry = (e) => (typeof e === "string" ? { p: e } : e);
// Is this ZIP complete? Compares the caption numbers inside with the book's page count.
function zipState(key, e) {
  e = fEntry(e);
  const exp = typeof pageCounts[key] === "number" ? pageCounts[key] : 0;
  if (e.err) return { text: "could not read ZIP", cls: "unknown" };
  if (e.max == null) return { text: "not checked", cls: "unknown" };
  if (!e.max) return { text: "no captionN pages inside", cls: "unknown" };
  const miss = e.miss || 0;
  // The page links inside say this whole file is another book.
  if (e.srcId && /^[a-z0-9]+\.[^/]+$/i.test(key || "") && e.srcId.toLowerCase() !== String(key).toLowerCase())
    return { text: `⚠ this ZIP is another book (${e.srcId})`, cls: "bad", bad: true, wrongBook: true };
  const foreign = new Set(e.foreign || []);
  const fx = foreign.size ? ` · ${foreign.size} page${foreign.size > 1 ? "s" : ""} from another book (${[...foreign].slice(0, 5).join(", ")}${foreign.size > 5 ? ", …" : ""})` : "";
  const uv = e.unverified ? ` · ${e.unverified} page${e.unverified > 1 ? "s" : ""} can't be verified` : "";
  if (exp) {
    // Count only real page numbers 1…pages; report numbers above that separately.
    const have = e.r ? fromRanges(e.r) : null;
    let got, all = [];
    if (have) { got = 0; for (let i = 1; i <= exp; i++) have.has(i) && !foreign.has(i) ? got++ : all.push(i); }
    else { got = Math.min(e.n, exp); all = (e.missList || []).slice(); for (let i = e.max + 1; i <= exp; i++) all.push(i); }
    const extra = have ? [...have].filter((n) => n > exp).sort((a, b) => a - b) : (e.max > exp ? [e.max] : []);
    const ex = extra.length ? ` · ${extra.length} extra above ${exp} (${extra.slice(0, 5).join(", ")}${extra.length > 5 ? ", …" : ""})` : "";
    if (!all.length && (have || !miss)) return { text: `✓ complete ${exp}/${exp}` + ex + uv, cls: "good", good: true };
    return { text: `⚠ ${got}/${exp} pages – ${all.length} missing` + ex + fx + uv, cls: "bad", bad: true, list: all.slice(0, 10), all };
  }
  if (miss) {
    const have = e.r ? fromRanges(e.r) : null, all = [];
    if (have) for (let i = 1; i <= e.max; i++) if (!have.has(i)) all.push(i);
    return { text: `⚠ last page ${e.max}, ${miss} missing in between`, cls: "bad", bad: true, list: e.missList, all: have ? all : null };
  }
  return { text: `last page ${e.max} – page count needed (Deep search)`, cls: "unknown" };
}
let picked = new Set();   // htids you ticked in the list

// ---- The Moody's list with a checkbox per book ----
function shownRows() {
  const pr = priorities();
  const q = $("search").value.trim().toLowerCase();
  return MOODYS_ROWS.map((r, i) => ({ r, row: i + 1 }))
    .filter(({ r }) => pr.includes(r[0]))
    .filter(({ r, row }) => !q || (nameOf(r) + " " + r[4] + " " + row).toLowerCase().includes(q));
}
function copyName(text, msg = "Name copied ✓") {
  navigator.clipboard.writeText(text).then(() => toast(msg)).catch(() => {
    const t = document.createElement("textarea"); t.value = text; document.body.append(t); t.select();
    try { document.execCommand("copy"); toast(msg); } catch {} t.remove();
  });
}
let toastTimer;
function toast(msg) {
  let el = document.getElementById("toast");
  if (!el) { el = document.createElement("div"); el.id = "toast"; document.body.append(el); }
  el.textContent = msg; el.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 1600);
}
function savePicked() { chrome.storage.local.set({ batchPick: [...picked] }); }
function renderPick() {
  const box = $("pick");
  box.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (const { r, row } of shownRows()) {
    const l = document.createElement("label");
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.checked = picked.has(r[3]);
    cb.addEventListener("change", () => {
      cb.checked ? picked.add(r[3]) : picked.delete(r[3]);
      savePicked(); updateSelCount();
    });
    const num = document.createElement("span"); num.className = "num"; num.textContent = row;
    // The name is a link: click it to open the book on the site (in a new tab).
    const nm = document.createElement("a"); nm.className = "nm"; nm.textContent = nameOf(r);
    nm.href = r[6]; nm.target = "_blank"; nm.rel = "noopener"; nm.title = "Open this book on the site";
    // Click: open the book AND copy its name to the clipboard.
    nm.addEventListener("click", (e) => { e.stopPropagation(); copyName(nameOf(r)); });
    const pri = document.createElement("span"); pri.className = "tag"; pri.textContent = "P" + r[0];
    l.append(cb, num, nm);
    if (pageCounts[r[3]] != null) {
      const pg = document.createElement("span");
      pg.className = "tag pages" + (pageCounts[r[3]] === "?" ? " unknown" : "");
      pg.textContent = pageCounts[r[3]] === "?" ? "? pages" : pageCounts[r[3]] + " pages";
      pg.title = pageCounts[r[3]] === "?" ? "Deep search could not read the page count" : "Found by deep search";
      l.append(pg);
    }
    l.append(pri);
    if (folderHave[r[3]]) {
      const f = document.createElement("span"); f.className = "tag folder";
      const list = folderHave[r[3]].map(fEntry), n = list.length;
      const states = list.map((e) => zipState(r[3], e));
      const st = states.find((x) => x.good) || states.find((x) => x.bad) || states[0];
      f.textContent = "📁 in folder ×" + n + " · " + st.text;
      f.className = "tag folder " + st.cls;
      f.title = "Click to open the file or its folder\n" + list.map((e, i) => baseName(e.p) + " – " + states[i].text).join("\n");
      f.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); fileMenu(f, folderHave[r[3]]); });
      const x = document.createElement("button"); x.className = "unmark"; x.textContent = "✕"; x.title = "Remove the folder mark";
      x.addEventListener("click", async (e) => {
        e.preventDefault(); e.stopPropagation();
        delete folderHave[r[3]];
        await chrome.storage.local.set({ folderHave });
      });
      f.append(x);
      l.append(f);
    }
    if (doneKeys.includes(r[3])) {
      const d = document.createElement("span"); d.className = "tag ok"; d.textContent = "✓ downloaded";
      // Click ✕ to take the mark off, so this book can be downloaded again.
      const x = document.createElement("button"); x.className = "unmark"; x.textContent = "✕"; x.title = "Remove the downloaded mark";
      x.addEventListener("click", async (e) => {
        e.preventDefault(); e.stopPropagation();
        const st = await chrome.storage.local.get({ batchDone: [] });
        await chrome.storage.local.set({ batchDone: st.batchDone.filter((k) => k !== r[3]) });
      });
      d.append(x);
      l.append(d);
    }
    frag.append(l);
  }
  box.append(frag);
  if (!box.children.length) box.textContent = "No books match.";
  updateSelCount();
}
async function updateSelCount() {
  $("selCount").textContent = picked.size;
  render((await chrome.storage.local.get({ batch: null })).batch);
}

async function refreshCounts() {
  const s = await chrome.storage.local.get({ batchDone: [], pageCounts: {}, folderHave: {} });
  doneKeys = s.batchDone; pageCounts = s.pageCounts; folderHave = s.folderHave;
  $("doneCount").textContent = doneKeys.length;
  $("mCount").textContent = MOODYS_ROWS.length;
}

// How far the running book (or repair) is, as its tab reports it. Shown in place,
// so the list doesn't jump while you're reading it.
let progress = null, liveEl = null, liveTab = null;
function liveText(p) {
  return ` – ${p.done} of ${p.total} pages (${p.total ? Math.floor((p.done / p.total) * 100) : 0}%)` + (p.note ? ". " + p.note : `, ${p.left}`);
}
function showProgress() {
  const p = progress && progress.tab === liveTab ? progress : null;
  if (liveEl) { liveEl.textContent = p ? liveText(p) : ""; liveEl.className = p && p.note ? "err" : "live"; }
  const r = $("repairLive");
  r.textContent = progress && progress.tab === repairTab ? liveText(progress) : "";
}
let repairTab = null;
const LABEL = { filling: "↩ filling in…", incomplete: "⚠ incomplete", queued: "waiting", loading: "opening…", waiting: "loading…", pages: "saving pages…", scrolling: "scrolling…", saving: "saving ZIP…", done: "✓ saved", failed: "✗ failed", skipped: "skipped" };

function render(b) {
  const list = $("items");
  if (!b || !b.items || !b.items.length) {
    const preview = chosenItems();
    const skip = $("skipDone").checked;
    const n = preview.filter((it) => !(skip && isDone(it.key))).length;
    $("summary").textContent = `${n} books will be downloaded.`;
    list.innerHTML = "";
    return;
  }
  const c = (st) => b.items.filter((i) => i.status === st).length;
  const inc = b.items.find((i) => i.status === "incomplete"), nInc = c("incomplete");
  const state = b.running ? "Running" : b.why && !b.finished ? b.why : b.finished ? "Finished" : inc ? "⚠ Stopped – a book did not load completely (" + inc.error + "). Change the settings if you like and press Start to go on with its missing pages. Status" : "Paused – Start goes on from where it stopped";
  $("summary").textContent = `${state} – ${c("done")} saved, ${c("failed")} failed, ` + (nInc && (b.finished || b.running) ? `${nInc} with missing pages, ` : "") +
    `${b.items.length - c("done") - c("failed") - (b.finished || b.running ? nInc : 0)} left of ${b.items.length}.` +
    (b.finished && nInc ? " Books with missing pages are not saved; their pages are kept. Press Start later to try only the missing ones." : "");
  list.innerHTML = ""; liveEl = null;
  b.items.forEach((it, i) => {
    const li = document.createElement("li");
    li.className = it.status + (i === b.idx && b.running ? " active" : "");
    const st = document.createElement("span");
    st.className = "st";
    st.textContent = LABEL[it.status] || it.status;
    const a = document.createElement("a");
    a.href = it.url; a.target = "_blank"; a.rel = "noopener"; a.textContent = it.name || it.url;
    a.addEventListener("click", () => copyName(it.name || it.url));
    li.append(st, " ", a);
    if (!it.pages && typeof pageCounts[it.key] === "number") { const pg = document.createElement("span"); pg.className = "pg"; pg.textContent = " (" + pageCounts[it.key] + " pages)"; li.append(pg); }
    if (it.pages) { const pg = document.createElement("span"); pg.className = "pg"; pg.textContent = " (" + it.pages + ")"; li.append(pg); }
    if (i === b.idx && b.running && it.status === "pages") {
      liveEl = document.createElement("span"); liveTab = b.tabId;
      li.append(liveEl);
      showProgress();
    } else if (it.kept && ["queued", "loading", "waiting"].includes(it.status)) {
      const e = document.createElement("span"); e.className = "live"; e.textContent = ` – ${it.kept} pages are here already`; li.append(e);
    }
    if (it.note) { const e = document.createElement("span"); e.className = "err"; e.textContent = " – " + it.note; li.append(e); }
    if (it.error) { const e = document.createElement("span"); e.className = "err"; e.textContent = " – " + it.error; li.append(e); }
    if (it.status === "incomplete" && it.kept) {
      const s = document.createElement("button"); s.className = "small2 keepbtn"; s.textContent = `💾 Save the ${it.kept} pages anyway`;
      s.title = "Saves a ZIP whose name says it's incomplete. The pages stay here, so Start can still get the missing ones.";
      s.addEventListener("click", async () => { const r = await chrome.runtime.sendMessage({ type: "saveKept", key: it.key }); toast(r && r.ok ? "Saving…" : (r && r.error) || "Nothing to save."); });
      li.append(" ", s);
    }
    if (it.file) li.title = it.file;
    list.append(li);
  });
  // Keep the running book in sight inside the list (without moving the page itself).
  const active = list.querySelector(".active");
  if (active && b.idx !== shownIdx) { shownIdx = b.idx; list.scrollTop = active.offsetTop - list.offsetTop - list.clientHeight / 2; }
}
let shownIdx = -1;

async function load() {
  await refreshCounts();
  progress = (await chrome.storage.session.get({ progress: null })).progress;
  picked = new Set((await chrome.storage.local.get({ batchPick: [] })).batchPick);
  renderPick();
  const s = await chrome.storage.local.get({ batch: null, batchSettings: null });
  if (s.batchSettings) {
    $("speed").value = s.batchSettings.speed; $("wait").value = s.batchSettings.wait; $("gap").value = s.batchSettings.gap;
  }
  if (location.hash === "#dynamic") $("speed").value = "dynamic";
  const look = await chrome.storage.local.get({ way: "pages", along: true });
  $("way").value = look.way; $("along").checked = look.along;
  showDyn(); showWay();
  render(s.batch);
  renderScan((await chrome.storage.local.get({ scan: null })).scan);
  showFolder();
}

const readSettings = () => ({ speed: $("speed").value, wait: Math.max(3, +$("wait").value || 10), gap: Math.max(0, +$("gap").value || 0) });
$("start").addEventListener("click", async () => {
  const s = await chrome.storage.local.get({ batch: null });
  const tabOpen = s.batch && s.batch.tabId != null && await chrome.tabs.get(s.batch.tabId).catch(() => null);
  if (s.batch && s.batch.running && tabOpen) return;
  // A paused run (or one whose tab is gone) continues where it stopped.
  if (s.batch && s.batch.items && !s.batch.finished) {
    const now = readSettings();
    await chrome.storage.local.set({ batchSettings: now });
    await chrome.runtime.sendMessage({ type: "batchResume", ...now });
    return;
  }
  const skip = $("skipDone").checked;
  const chosen = chosenItems();
  const items = chosen.filter((it) => !(skip && isDone(it.key)))
    .map((it) => ({ ...it, status: "queued" }));
  const settings = readSettings();
  // Chosen books that already have an incomplete ZIP: complete those first (missing pages only).
  const fixes = chosen.map((it) => needsRepair(it.key)).filter(Boolean);
  if (fixes.length) {
    await chrome.storage.local.set({ batchSettings: settings, afterRepair: items.length ? { items, settings } : null });
    $("summary").textContent = `First completing ${fixes.length} incomplete ZIP${fixes.length > 1 ? "s" : ""} (missing pages only)` + (items.length ? `, then downloading ${items.length} new book${items.length > 1 ? "s" : ""}.` : ".");
    await queueRepairs(fixes);
    return;
  }
  if (!items.length) { $("summary").textContent = src() === "moodys" && !picked.size ? "Tick the books you want in the list first." : "Nothing to download – check the list or untick “Skip books already downloaded”."; return; }
  await chrome.storage.local.set({ batchSettings: settings });
  await chrome.runtime.sendMessage({ type: "batchStart", items, ...settings });
});
$("search").addEventListener("input", renderPick);
$("selShown").addEventListener("click", () => { for (const { r } of shownRows()) picked.add(r[3]); savePicked(); renderPick(); });
$("selNone").addEventListener("click", () => { picked.clear(); savePicked(); renderPick(); });
for (const c of document.querySelectorAll(".pr")) c.addEventListener("change", renderPick);

$("pause").addEventListener("click", () => chrome.runtime.sendMessage({ type: "batchPause" }));
$("stop").addEventListener("click", () => chrome.runtime.sendMessage({ type: "batchStop" }));
$("resetDone").addEventListener("click", async () => {
  await chrome.storage.local.set({ batchDone: [] });
  refreshCounts().then(() => chrome.storage.local.get({ batch: null }).then((s) => render(s.batch)));
});

for (const el of document.querySelectorAll("input, textarea, select")) {
  el.addEventListener("change", async () => render((await chrome.storage.local.get({ batch: null })).batch));
}
chrome.storage.onChanged.addListener(async (ch) => {
  if (ch.batchDone || ch.pageCounts || ch.folderHave) { await refreshCounts(); renderPick(); showFolder(); }
  if (ch.scan) renderScan(ch.scan.newValue);
  if (ch.along) $("along").checked = ch.along.newValue !== false;      // changed in the blue box on the book
  if (ch.progress) { progress = ch.progress.newValue || null; showProgress(); }
  if (ch.batch || ch.batchDone) render((await chrome.storage.local.get({ batch: null })).batch);
});
load();

// ---- Dynamic speed settings ----
const DYN_DEFAULT = { min: 100, max: 330, runMin: 3, runMax: 9, stopPct: 20, stopMin: 1, stopMax: 3.5 };
const DYN_FIELDS = { min: "dMin", max: "dMax", runMin: "dRunMin", runMax: "dRunMax", stopPct: "dStopPct", stopMin: "dStopMin", stopMax: "dStopMax" };
function showDyn() { $("dynBox").classList.toggle("show", $("speed").value === "dynamic"); }
function fillDyn(c) { for (const [k, id] of Object.entries(DYN_FIELDS)) $(id).value = c[k]; }
function readDyn() {
  const c = {};
  for (const [k, id] of Object.entries(DYN_FIELDS)) { const v = parseFloat($(id).value); c[k] = isNaN(v) ? DYN_DEFAULT[k] : v; }
  if (c.max < c.min) [c.min, c.max] = [c.max, c.min];
  if (c.runMax < c.runMin) [c.runMin, c.runMax] = [c.runMax, c.runMin];
  if (c.stopMax < c.stopMin) [c.stopMin, c.stopMax] = [c.stopMax, c.stopMin];
  c.stopPct = Math.min(100, Math.max(0, c.stopPct));
  return c;
}
chrome.storage.local.get({ dynamicCfg: DYN_DEFAULT }).then((st) => { fillDyn({ ...DYN_DEFAULT, ...st.dynamicCfg }); showDyn(); showWay(); });
for (const id of Object.values(DYN_FIELDS)) $(id).addEventListener("change", () => { chrome.storage.local.set({ dynamicCfg: readDyn() }); showWay(); });
$("dReset").addEventListener("click", () => { fillDyn(DYN_DEFAULT); chrome.storage.local.set({ dynamicCfg: DYN_DEFAULT }); showWay(); });
$("speed").addEventListener("change", () => { showDyn(); showWay(); });

// ---- How HathiTrust books are saved, and about how long that takes ----
const SECONDS = { veryslow: 12.8, slow: 6.4, slownormal: 3.9, normal: 2.6, normalfast: 1.8, fast: 1.8 };   // per page, inside the site's limit
function showWay() {
  let s = SECONDS[$("speed").value];
  if (!s) {
    const c = readDyn(), f = 1 / Math.max(0.01, 1 - c.stopPct / 100 * ((c.stopMin + c.stopMax) / 2) / ((c.stopMin + c.stopMax) / 2 + (c.runMin + c.runMax) / 2));
    s = Math.max(1.8, 770 / Math.max(5, (c.min + c.max) / 2)) * f;
  }
  $("alongBox").hidden = $("way").value !== "pages";
  const min = Math.round(s * 1000 / 60);
  $("wayHint").textContent = $("way").value === "pages"
    ? `Works behind other tabs too. At this speed 1,000 pages take about ${min >= 90 ? Math.floor(min / 60) + " h " + (min % 60) + " min" : min + " min"}; never faster than the site allows (50 pages a minute at most).`
    : "The way of older versions. The site loads pages only while the crawl tab is in front of you.";
}
$("way").addEventListener("change", async () => { await chrome.storage.local.set({ way: $("way").value }); showWay(); });
$("along").addEventListener("change", () => chrome.storage.local.set({ along: $("along").checked }));
if (location.hash === "#dynamic") { $("speed").value = "dynamic"; showDyn(); }

// ---- Deep search: count each book's pages (nothing is downloaded) ----
function renderScan(sc) {
  const el = $("scanStatus");
  if (!sc || !sc.items) { el.textContent = ""; return; }
  const total = sc.items.length, done = Math.min(sc.idx, total);
  const cur = sc.items[sc.idx];
  const tail = ` – ${sc.found} counted` + (sc.unknown ? `, ${sc.unknown} unknown` : "");
  if (sc.finished) el.textContent = `✓ Deep search finished: ${done} of ${total} books` + tail + ".";
  else if (sc.running) el.textContent = sc.note || `🔍 Deep search: book ${Math.min(done + 1, total)} of ${total} – ${cur ? cur.name || cur.url : ""}`;
  else el.textContent = `Deep search paused at book ${done + 1} of ${total}` + tail + ". Press Deep search to continue.";
}
$("scanGo").addEventListener("click", async () => {
  const st = await chrome.storage.local.get({ scan: null, batch: null });
  if (st.batch && st.batch.running) { $("scanStatus").textContent = "Pause the download crawl first."; return; }
  if (st.scan && !st.scan.running && !st.scan.finished && st.scan.items) { await chrome.runtime.sendMessage({ type: "scanResume" }); return; }
  let items = chosenItems();
  if (!items.length) { $("scanStatus").textContent = src() === "moodys" ? "Tick the books you want in the list first." : "Your list is empty."; return; }
  // Books already counted are skipped; if all are counted, count them again.
  const todo = items.filter((it) => pageCounts[it.key] == null || pageCounts[it.key] === "?");
  if (todo.length) items = todo;
  const gap = Math.max(0, +$("gap").value || 0);
  const r = await chrome.runtime.sendMessage({ type: "scanStart", items: items.map(({ key, name, url }) => ({ key, name, url })), gap });
  if (r && r.error) $("scanStatus").textContent = r.error;
});
$("scanStop").addEventListener("click", () => chrome.runtime.sendMessage({ type: "scanStop", keep: true }));

// ---- Check a folder for ZIPs you already have ----
const UIDB = {
  open() { return new Promise((res, rej) => { const q = indexedDB.open("image-collector-ui", 1); q.onupgradeneeded = () => q.result.createObjectStore("kv"); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); },
  async get(k) { const db = await this.open(); return new Promise((res) => { const q = db.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(null); }); },
  async set(k, v) { const db = await this.open(); return new Promise((res) => { const t = db.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = res; t.onerror = res; }); }
};
const COPY = /(\s*(\(\d+\)|\[\d+\]|-\s*copy(\s*\d+)?|copy))+$/i;   // "(2)", " (1)", "- Copy"
const norm = (s) => s.toLowerCase().replace(/\.zip$/i, "").replace(COPY, "").normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");

// Which books in the list have a ZIP among these file names.
function matchFiles(fileNames) {
  const books = src() === "moodys"
    ? MOODYS_ROWS.map((r) => ({ key: r[3], name: nameOf(r), id: r[3].toLowerCase() }))
    : chosenItems().map((it) => ({ key: it.key, name: it.name || "", id: "" }));
  for (const b of books) b.n = norm(b.name);
  const have = {}, unmatched = [];
  for (const f of fileNames) {
    const base = f.split("/").pop();
    const low = base.toLowerCase(), n = norm(base);
    // 1) the HathiTrust id is in the file name; 2) same name; 3) a shortened name that fits only one book.
    let hit = books.filter((b) => b.id && low.includes(b.id));
    if (!hit.length && n) hit = books.filter((b) => b.n && b.n === n);
    if (!hit.length && n.length >= 25) { const p = books.filter((b) => b.n.startsWith(n)); if (p.length === 1) hit = p; }
    if (hit.length === 1 || (hit.length > 1 && hit.every((b) => b.key === hit[0].key))) (have[hit[0].key] ||= []).push(f);
    else unmatched.push(f);
  }
  return { have, unmatched };
}

const zipHandles = new Map();   // path -> file handle
// Read only the list of names inside a ZIP (its central directory at the end), not the images.
async function zipEntries(file) {
  const tailLen = Math.min(file.size, 70000);
  const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not a ZIP");
  let count = tail.getUint16(eocd + 10, true), size = tail.getUint32(eocd + 12, true), off = tail.getUint32(eocd + 16, true);
  if (off === 0xffffffff || size === 0xffffffff || count === 0xffff) {   // ZIP64
    const loc = eocd - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== 0x07064b50) throw new Error("bad ZIP64");
    const z64off = Number(tail.getBigUint64(loc + 8, true));
    const z = new DataView(await file.slice(z64off, z64off + 56).arrayBuffer());
    size = Number(z.getBigUint64(40, true)); off = Number(z.getBigUint64(48, true));
  }
  const cd = new DataView(await file.slice(off, off + size).arrayBuffer());
  const dec = new TextDecoder(), entries = [];
  for (let i = 0; i + 46 <= cd.byteLength && cd.getUint32(i, true) === 0x02014b50;) {
    const nl = cd.getUint16(i + 28, true), xl = cd.getUint16(i + 30, true), cl = cd.getUint16(i + 32, true);
    const e = { nameBytes: new Uint8Array(cd.buffer.slice(i + 46, i + 46 + nl)), method: cd.getUint16(i + 10, true), crc: cd.getUint32(i + 16, true),
      csize: cd.getUint32(i + 20, true), usize: cd.getUint32(i + 24, true), off: cd.getUint32(i + 42, true) };
    e.name = dec.decode(e.nameBytes);
    // ZIP64 extra field holds the real sizes / offset when these are 0xffffffff.
    for (let x = i + 46 + nl, end = x + xl; x + 4 <= end;) {
      const id = cd.getUint16(x, true), len = cd.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (e.usize === 0xffffffff) { e.usize = Number(cd.getBigUint64(q, true)); q += 8; }
        if (e.csize === 0xffffffff) { e.csize = Number(cd.getBigUint64(q, true)); q += 8; }
        if (e.off === 0xffffffff) { e.off = Number(cd.getBigUint64(q, true)); }
      }
      x += 4 + len;
    }
    entries.push(e);
    i += 46 + nl + xl + cl;
  }
  return entries;
}
async function zipNames(file) { return (await zipEntries(file)).map((e) => e.name); }
const pageOf = (name) => { const m = name.match(/(?:^|\/)caption(\d+)\.\w+$/i); return m ? +m[1] : 0; };
// [[1,50],[52,900]] <-> Set of page numbers (compact to store).
function toRanges(nums) {
  const a = [...nums].sort((x, y) => x - y), out = [];
  for (const n of a) { const last = out[out.length - 1]; if (last && n === last[1] + 1) last[1] = n; else out.push([n, n]); }
  return out;
}
function fromRanges(r) { const s = new Set(); for (const [a, b] of r || []) for (let i = a; i <= b; i++) s.add(i); return s; }
// Highest captionN in the ZIP, how many distinct pages, and gaps below the highest.
async function zipPages(path, readSources) {
  try {
    const file = await zipHandles.get(path).getFile();
    const ents = await zipEntries(file);
    const names = ents.map((e) => e.name);
    let srcId = "", srcUrl = "", foreign = [], unverified = 0;
    const se = ents.find((e) => /(^|\/)_sources\.txt$/i.test(e.name));
    if (se) {
      const txt = new TextDecoder().decode(await entryBytes(file, se)).replace(/%3A/gi, ":").replace(/%2F/gi, "/").replace(/%24/g, "$");
      // The most common book id among the page links (…pt?id=nyp.334330…&seq=…).
      const count = {};
      for (const m of txt.matchAll(/[?&;]id=([A-Za-z0-9.$:_\/-]+)/g)) count[m[1]] = (count[m[1]] || 0) + 1;
      srcId = Object.keys(count).sort((a, b) => count[b] - count[a])[0] || "";
      const um = srcId && txt.match(new RegExp("https?://\\S*[?&;]id=" + srcId.replace(/[.$]/g, "\\$&") + "\\S*"));
      srcUrl = um ? um[0] : "";
      // Each page's line says which page (book) it came from: find pages from another book.
      const from = new Map();
      for (const line of txt.split(/\r?\n/)) {
        const [fname, , pg] = line.split("\t");
        const k = fname && pageOf(fname);
        if (!k || !/^caption\d+\.\w+$/i.test(fname)) continue;
        const m = (pg || "").match(/[?&;]id=([A-Za-z0-9.$:_\/-]+)/);
        if (m) from.set(fname, m[1]);
      }
      for (const n of names) {
        if (!/(^|\/)caption\d+\.\w+$/i.test(n)) continue;
        const id = from.get(baseName(n));
        if (!id) unverified++;
        else if (srcId && id !== srcId) foreign.push(pageOf(n));
      }
    }
    const nums = new Set();
    let images = 0;
    for (const n of names) { const k = pageOf(n); if (k) { nums.add(k); images++; } }
    const max = nums.size ? Math.max(...nums) : 0, missList = [];
    let miss = 0;
    for (let i = 1; i <= max; i++) if (!nums.has(i)) { miss++; if (missList.length < 10) missList.push(i); }
    // images > distinct pages means the same page is in the ZIP more than once.
    return { p: path, max, n: nums.size, miss, missList, r: toRanges(nums), dup: images - nums.size, srcId, srcUrl,
      foreign: [...new Set(foreign)].sort((a, b) => a - b), unverified, noSources: !se };
  } catch (e) { return { p: path, err: e.message }; }
}
async function listZips(dir, depth = 0, out = [], prefix = "") {
  for await (const [name, h] of dir.entries()) {
    if (h.kind === "file" && /\.zip$/i.test(name)) { out.push(prefix + name); zipHandles.set(prefix + name, h); }
    else if (h.kind === "directory" && depth < 2) await listZips(h, depth + 1, out, prefix + name + "/");
  }
  return out;
}
async function checkFolder(dir) {
  $("folderStatus").textContent = "Reading the folder…";
  const files = await listZips(dir);
  const { have, unmatched } = matchFiles(files);
  const all = Object.values(have).flat();
  let done = 0;
  for (const key of Object.keys(have)) {
    const out = [];
    for (const p of have[key]) {
      $("folderStatus").textContent = `Checking pages inside the ZIPs… ${++done} of ${all.length}`;
      out.push(await zipPages(p));
    }
    have[key] = out;
  }
  // Files whose name doesn't say which book: look inside. Every ZIP made by this
  // extension has _sources.txt with the page links, which contain the book's id.
  const unknown = [];
  for (const [i, p] of unmatched.entries()) {
    $("folderStatus").textContent = `Looking inside files with unknown names… ${i + 1} of ${unmatched.length}`;
    const z = await zipPages(p, true);
    const key = z.srcId ? keyForId(z.srcId) : null;
    if (key) { z.via = "sources"; (have[key] ||= []).push(z); }
    else unknown.push(z);
  }
  folderHave = have;
  const twice = Object.values(have).filter((a) => a.length > 1).length;
  const info = { folder: dir.name, files: files.length, books: Object.keys(have).length, twice, unmatched: unknown.map((z) => z.p).slice(0, 200), unmatchedCount: unknown.length,
    unknown: unknown.slice(0, 200).map(({ p, max, n, srcId, srcUrl, err }) => ({ p, max, n, srcId, srcUrl, err })), at: Date.now() };
  await chrome.storage.local.set({ folderHave, folderInfo: info });
  showFolder();
}
function pageSummary() {
  let good = 0, bad = 0, open = 0;
  for (const [k, list] of Object.entries(folderHave)) {
    const st = list.map((e) => zipState(k, e));
    if (st.some((x) => x.good)) good++; else if (st.every((x) => x.bad)) bad++; else open++;
  }
  return `. Pages: ${good} complete, ${bad} incomplete` + (bad ? " (🛠 Repair all fetches only their missing pages)" : "") + (open ? `, ${open} not known yet (run Deep search for their page count)` : "");
}
async function showFolder() {
  const { folderInfo: f } = await chrome.storage.local.get({ folderInfo: null });
  const handle = await UIDB.get("dir").catch(() => null);
  $("folderAgain").hidden = !handle; $("folderForget").hidden = !f;
  $("repairAll").hidden = !f || !cleanPlan().some((p) => p.fix);
  $("cleanGo").hidden = !f || !Object.values(folderHave).some((l) => l.length > 1 || l.some((e) => zipState(keyOfList(l), e).bad));
  const el = $("folderStatus");
  if (!f) { el.textContent = ""; el.title = ""; return; }
  el.textContent = `📁 “${f.folder}”: ${f.files} ZIP files – ${f.books} books in the list already have a ZIP` +
    (f.twice ? `, ${f.twice} of them more than once` : "") +
    pageSummary() +
    (f.unmatchedCount ? `. ${f.unmatchedCount} files could not be matched to a book – see the list below.` : ".");
  el.title = f.unmatched.join("\n");
  renderUnknown();
}
$("folderPick").addEventListener("click", async () => {
  if (!window.showDirectoryPicker) { $("folderStatus").textContent = "This browser can't open folders here – use Chrome or Edge."; return; }
  let dir;
  try { dir = await window.showDirectoryPicker({ mode: "read", id: "zips" }); } catch { return; }
  await UIDB.set("dir", dir).catch(() => {});
  await checkFolder(dir).catch((e) => ($("folderStatus").textContent = "Could not read the folder: " + e.message));
});
$("folderAgain").addEventListener("click", async () => {
  const dir = await UIDB.get("dir").catch(() => null);
  if (!dir) return;
  try {
    if (dir.requestPermission && (await dir.requestPermission({ mode: "read" })) !== "granted") return;
    await checkFolder(dir);
  } catch (e) { $("folderStatus").textContent = "Could not read the folder: " + e.message; }
});
$("folderForget").addEventListener("click", async () => {
  folderHave = {};
  await chrome.storage.local.set({ folderHave: {}, folderInfo: null });
  showFolder();
});

// ---- Click "📁 in folder": open the file, or show it in its folder ----
// Chrome can only open/show files it downloaded itself (they are in its download list).
const baseName = (p) => p.split("/").pop();
async function findDownload(path) {
  const name = baseName(path);
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const items = await chrome.downloads.search({ filenameRegex: "(^|[\\\\/])" + esc + "$", exists: true, state: "complete" }).catch(() => []);
  const { folderInfo } = await chrome.storage.local.get({ folderInfo: null });
  const dir = folderInfo ? folderInfo.folder : "";
  return items.find((d) => dir && d.filename.split(/[\\/]/).includes(dir)) || items[0] || null;
}
function closeMenu() { const m = document.getElementById("fileMenu"); if (m) m.remove(); }
document.addEventListener("click", (e) => { if (!e.target.closest("#fileMenu")) closeMenu(); });
async function fileMenu(anchor, entries) {
  const key = Object.keys(folderHave).find((k) => folderHave[k] === entries);
  const paths = entries.map((e) => fEntry(e).p);
  closeMenu();
  const m = document.createElement("div"); m.id = "fileMenu";
  const { folderInfo } = await chrome.storage.local.get({ folderInfo: null });
  for (const [i, p] of paths.entries()) {
    const row = document.createElement("div"); row.className = "fm-row";
    const nm = document.createElement("div"); nm.className = "fm-name"; nm.textContent = baseName(p);
    const zs = zipState(key, entries[i]);
    const stEl = document.createElement("span"); stEl.className = "fm-st " + zs.cls;
    stEl.textContent = zs.text + (zs.list && zs.list.length ? " (missing " + zs.list.join(", ") + (zs.list.length >= 10 ? ", …" : "") + ")" : "");
    nm.title = (folderInfo ? folderInfo.folder + "/" : "") + p;
    const d = await findDownload(p);
    const show = document.createElement("button"); show.textContent = "📂 Open location";
    const open = document.createElement("button"); open.textContent = "📄 Open file";
    if (d) {
      show.addEventListener("click", () => { chrome.downloads.show(d.id); closeMenu(); });
      open.addEventListener("click", () => { chrome.downloads.open(d.id); closeMenu(); });
    } else {
      const where = (folderInfo ? folderInfo.folder + "/" : "") + p.split("/").slice(0, -1).join("/");
      const note = () => { copyName(baseName(p), "Chrome didn't download this file, so it can't open it. Name copied – it's in “" + where.replace(/\/$/, "") + "”"); closeMenu(); };
      show.addEventListener("click", note); open.addEventListener("click", note);
      nm.textContent += "  (not in Chrome's download list)";
    }
    const left = document.createElement("div"); left.className = "fm-left"; left.append(nm, stEl);
    row.append(left, show, open);
    if (zs.bad && zs.all && zs.all.length) {
      const fix = document.createElement("button"); fix.textContent = "🛠 Repair";
      fix.title = `Open the book only at the ${zs.all.length} missing page(s), then save a new "(repaired)" ZIP next to this one. This file is kept.`;
      fix.addEventListener("click", () => { closeMenu(); startRepair(key, p, zs.all); });
      row.append(fix);
    }
    m.append(row);
  }
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  m.style.top = (window.scrollY + r.bottom + 4) + "px";
  m.style.left = Math.max(8, window.scrollX + r.right - m.offsetWidth) + "px";
}

// ---- Repair: load only the missing pages, then write "<name> (repaired).zip" ----
function bookFor(key) {
  const r = MOODYS_ROWS.find((x) => x[3] === key);
  if (r) return { url: r[6], name: nameOf(r) };
  const it = chosenItems().find((x) => x.key === key);
  return it ? { url: it.url, name: it.name } : null;
}
async function dirFor(path, write) {
  const root = await UIDB.get("dir");
  if (!root) throw new Error("check the folder again first");
  if (write && root.requestPermission && (await root.requestPermission({ mode: "readwrite" })) !== "granted")
    throw new Error("permission to save into the folder was not given");
  let d = root;
  for (const part of path.split("/").slice(0, -1)) d = await d.getDirectoryHandle(part);
  return d;
}
async function startRepair(key, path, missing, queued) {
  const book = bookFor(key);
  if (!book) { toast("Can't find this book's link."); return; }
  try { await dirFor(path, true); } catch (e) { $("repairText").textContent = "Repair: " + e.message; return; }
  const r = await chrome.runtime.sendMessage({ type: "repairStart", key, path, missing, url: book.url, name: book.name,
    expected: typeof pageCounts[key] === "number" ? pageCounts[key] : 0, queued: !!queued });
  if (r && r.error) $("repairText").textContent = r.error;
}
let building = false;
function renderRepair(f) {
  const box = $("repairBox");
  $("repairBuild").hidden = true; $("repairStop").hidden = true; $("repairLive").textContent = "";
  if (!f || f.mode !== "repair") { repairTab = null; $("repairText").textContent = ""; box.style.display = "none"; return; }
  box.style.display = "block";
  const name = baseName(f.path || "");
  repairTab = f.running && f.started ? f.tabId : null;
  showProgress();
  if (f.running) { $("repairText").textContent = `🛠 Repairing “${name}”: ${f.note || f.status || "starting…"}`; $("repairStop").hidden = false; return; }
  if (f.built) { $("repairText").textContent = f.built; return; }
  $("repairText").textContent = `🛠 “${name}”: ${f.status}`;
  if (f.done && f.stillMissing && f.stillMissing.length < f.missing.length) { $("repairBuild").hidden = false; buildRepaired(f, false); }
  else if (f.done && f.queued) {
    chrome.storage.local.get({ repairQueue: [] }).then(({ repairQueue }) => {
      if (repairQueue.length) $("repairText").textContent += ` No page loaded, so the other ${repairQueue.length} repair${repairQueue.length > 1 ? "s were" : " was"} stopped (the site may be refusing). Use 🧹 again later.`;
      chrome.storage.local.set({ repairQueue: [], afterRepair: null });
    });
  }
}
function sniffExt(b) {
  if (b[0] === 0xff && b[1] === 0xd8) return "jpg";
  if (b[0] === 0x89 && b[1] === 0x50) return "png";
  if (b[0] === 0x47 && b[1] === 0x49) return "gif";
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) return "webp";
  return "jpg";
}
async function buildRepaired(f, clicked) {
  if (building) return;
  const root = await UIDB.get("dir").catch(() => null);
  if (!root) return;
  // Saving into the folder needs your OK; without a click we only try if it was already given.
  if (!clicked && root.queryPermission && (await root.queryPermission({ mode: "readwrite" })) !== "granted") return;
  building = true;
  try {
    const dir = await dirFor(f.path, true);
    const name = baseName(f.path);
    const src = await (await dir.getFileHandle(name)).getFile();
    $("repairText").textContent = "🛠 Building the repaired ZIP…";
    const added = new Set(f.missing.filter((n) => !f.stillMissing.includes(n)));
    const { images: imgs, tabId: repTab, book: repBook } = await chrome.runtime.sendMessage({ type: "repairImages", pages: [...added] });
    const items = [];
    const ents = await zipEntries(src);
    // Keep the old page list, minus pages being replaced; new pages get their own lines.
    const se = ents.find((e) => /(^|\/)_sources\.txt$/i.test(e.name));
    let srcLines = se ? new TextDecoder().decode(await entryBytes(src, se)).split(/\r?\n/).filter(Boolean) : ["file\timage url\tfound on page"];
    const gotNew = new Set(imgs.map((im) => +im.name.slice(7)));
    srcLines = srcLines.filter((l) => { const k = pageOf(l.split("\t")[0] || ""); return !(k && gotNew.has(k) && /^caption\d+\.\w+$/i.test(l.split("\t")[0])); });
    // Pages from the old ZIP: copied as they are (not loaded into memory).
    for (const e of ents) {
      if (/\/$/.test(e.name) || e === se) continue;
      // A page from another book (or missing) that the repair loaded again is replaced.
      if (gotNew.has(pageOf(e.name)) && /(^|\/)caption\d+\.\w+$/i.test(e.name)) continue;
      const h = new DataView(await src.slice(e.off, e.off + 30).arrayBuffer());
      const start = e.off + 30 + h.getUint16(26, true) + h.getUint16(28, true);
      items.push({ page: pageOf(e.name) || 1e9, raw: { nameBytes: e.nameBytes, data: src.slice(start, start + e.csize), crc: e.crc, csize: e.csize, usize: e.usize, method: e.method } });
    }
    const have = new Set(items.map((i) => i.page));
    for (const im of imgs) {
      const n = +im.name.slice(7);
      if (have.has(n)) continue;
      let bytes;
      if (im.stored) { const rec = await DB.get(im.stored); if (!rec) continue; bytes = new Uint8Array(rec.data); }
      else { const res = await fetch(im.url).catch(() => null); if (!res || !res.ok) continue; bytes = new Uint8Array(await res.arrayBuffer()); }
      have.add(n);
      const fname = `caption${n}.${sniffExt(bytes)}`;
      items.push({ page: n, name: fname, bytes });
      srcLines.push(`${fname}\t${im.stored ? (im.source || "(image made inside the page, blob:)") : im.url}\t${im.page || ""}`);
    }
    items.push({ page: 2e9, name: "_sources.txt", bytes: new TextEncoder().encode(srcLines.join("\n") + "\n") });
    items.sort((a, b) => a.page - b.page);
    const zip = new ZipWriter();
    for (const it of items) it.raw ? zip.addRaw(it.raw) : zip.add(it.name, it.bytes);
    const blob = zip.finish();
    const outName = name.replace(/(\s*\(repaired\))?\.zip$/i, "") + " (repaired).zip";
    const fh = await dir.getFileHandle(outName, { create: true });
    const w = await fh.createWritable();
    await w.write(blob); await w.close();
    // Check the new file the same way as the others.
    const outPath = f.path.split("/").slice(0, -1).concat(outName).join("/");
    zipHandles.set(outPath, fh);
    const res = await zipPages(outPath);
    const list = (folderHave[f.key] || []).filter((e) => fEntry(e).p !== outPath);
    list.push(res);
    folderHave[f.key] = list;
    await chrome.storage.local.set({ folderHave });
    const st = zipState(f.key, res);
    let removedOld = "";
    if (f.queued && st.good) {
      try { await dir.removeEntry(name); removedOld = " The old incomplete copy was deleted.";
        folderHave[f.key] = folderHave[f.key].filter((e) => fEntry(e).p !== f.path); await chrome.storage.local.set({ folderHave });
      } catch {}
    }
    f.built = `🛠 Saved “${outName}”${removedOld ? "" : " next to the old file (kept)"}: ${st.text}` + (st.all && st.all.length ? ` – still missing ${st.all.slice(0, 15).join(", ")}${st.all.length > 15 ? ", …" : ""}` : "") + "." + removedOld;
    await chrome.storage.local.set({ fill: f });
    await chrome.runtime.sendMessage({ type: "clear", tabId: repTab, book: repBook });
    if (f.queued) setTimeout(nextRepair, 2000);
  } catch (e) {
    $("repairText").textContent = "🛠 Could not build the repaired ZIP: " + e.message;
    $("repairBuild").hidden = false;
  } finally { building = false; }
}
$("repairBuild").addEventListener("click", async () => { const { fill } = await chrome.storage.local.get({ fill: null }); if (fill) buildRepaired(fill, true); });
$("repairStop").addEventListener("click", () => chrome.runtime.sendMessage({ type: "repairStop" }));
chrome.storage.onChanged.addListener((ch) => { if (ch.fill) renderRepair(ch.fill.newValue); });
chrome.storage.local.get({ fill: null }).then((st) => renderRepair(st.fill));

// ---- Keep the best copy of each book, delete the others, repair the kept one ----
const keyOfList = (l) => Object.keys(folderHave).find((k) => folderHave[k] === l);
function copyScore(key, e) {
  e = fEntry(e);
  const st = zipState(key, e);
  const exp = typeof pageCounts[key] === "number" ? pageCounts[key] : 0;
  const got = st.all ? (exp || e.max || 0) - st.all.length : (e.n || 0);
  // More real pages first, then fewer duplicates/extras, then a repaired file, then the shorter (original) name.
  return [st.good ? 1 : 0, got, -(e.dup || 0), /\(repaired\)/i.test(e.p) ? 1 : 0, -baseName(e.p).length];
}
const better = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };
function cleanPlan() {
  const plan = [];
  for (const [key, list0] of Object.entries(folderHave)) {
    const list = list0.map(fEntry).filter((e) => !e.err);
    if (!list.length) continue;
    let best = list[0];
    for (const e of list.slice(1)) if (better(copyScore(key, e), copyScore(key, best))) best = e;
    const del = list.filter((e) => e !== best);
    const st = zipState(key, best);
    const fix = st.bad && st.all && st.all.length ? st.all : null;
    if (del.length || fix) plan.push({ key, keep: best, keepText: st.text, del, fix });
  }
  return plan;
}
const bookName = (key) => (bookFor(key) || {}).name || key;
function showClean() {
  const plan = cleanPlan(), box = $("cleanBox");
  box.innerHTML = "";
  if (!plan.length) { box.textContent = "Nothing to do: every book has one copy and none needs repair."; box.classList.add("show"); return; }
  const nDel = plan.reduce((a, p) => a + p.del.length, 0), nFix = plan.filter((p) => p.fix).length;
  const h = document.createElement("b");
  h.textContent = `${plan.length} books: ${nDel} extra cop${nDel === 1 ? "y" : "ies"} will be deleted, ${nFix} kept cop${nFix === 1 ? "y needs" : "ies need"} repair. Please check the list:`;
  const ul = document.createElement("ul");
  for (const p of plan) {
    const li = document.createElement("li");
    const t = document.createElement("div"); t.textContent = bookName(p.key);
    const k = document.createElement("div"); k.className = "keep"; k.textContent = `✓ keep: ${baseName(p.keep.p)} – ${p.keepText}`;
    li.append(t, k);
    for (const d of p.del) { const x = document.createElement("div"); x.className = "del"; x.textContent = `🗑 ${baseName(d.p)} – ${zipState(p.key, d).text}`; li.append(x); }
    if (p.fix) { const f = document.createElement("div"); f.className = "fix"; f.textContent = `🛠 then repair the kept copy (${p.fix.length} missing page${p.fix.length > 1 ? "s" : ""}); when the repaired file is complete, the old copy is deleted too`; li.append(f); }
    ul.append(li);
  }
  const row = document.createElement("div"); row.className = "btnrow";
  const go = document.createElement("button"); go.className = "primary"; go.id = "cleanConfirm";
  go.textContent = nDel ? `Delete ${nDel} file${nDel > 1 ? "s" : ""}` + (nFix ? ` and repair ${nFix}` : "") : `Repair ${nFix}`;
  const no = document.createElement("button"); no.textContent = "Cancel";
  no.addEventListener("click", () => box.classList.remove("show"));
  go.addEventListener("click", () => runClean(plan));
  const warn = document.createElement("p"); warn.className = "muted"; warn.textContent = "Deleted files are removed from the folder for good (not moved to the Recycle Bin).";
  row.append(go, no);
  box.append(h, ul, warn, row);
  box.classList.add("show");
}
async function removeFile(path) {
  const dir = await dirFor(path, true);
  await dir.removeEntry(baseName(path));
}
async function runClean(plan) {
  const box = $("cleanBox");
  let deleted = 0; const errors = [];
  try { await dirFor(plan[0].keep.p, true); } catch (e) { box.textContent = "Could not get permission: " + e.message; return; }
  for (const p of plan) {
    for (const d of p.del) {
      try { await removeFile(d.p); deleted++; } catch (e) { errors.push(baseName(d.p) + ": " + e.message); continue; }
      folderHave[p.key] = folderHave[p.key].filter((e) => fEntry(e).p !== d.p);
    }
  }
  await chrome.storage.local.set({ folderHave });
  const queue = plan.filter((p) => p.fix).map((p) => ({ key: p.key, path: p.keep.p, missing: p.fix }));
  await chrome.storage.local.set({ repairQueue: queue });
  box.textContent = `🧹 Deleted ${deleted} file${deleted === 1 ? "" : "s"}.` + (errors.length ? ` Could not delete: ${errors.join("; ")}.` : "") +
    (queue.length ? ` Repairing ${queue.length} book${queue.length > 1 ? "s" : ""} one after another – keep this page open.` : "");
  if (queue.length) nextRepair();
}
async function queueRepairs(plans) {
  const queue = plans.map((p) => ({ key: p.key, path: p.keep.p, missing: p.fix }));
  try { await dirFor(queue[0].path, true); } catch (e) { $("repairText").textContent = "Repair: " + e.message; $("repairBox").style.display = "block"; return; }
  await chrome.storage.local.set({ repairQueue: queue, repairTotal: queue.length });
  nextRepair();
}
async function nextRepair() {
  const { repairQueue: q, afterRepair } = await chrome.storage.local.get({ repairQueue: [], afterRepair: null });
  if (!q.length) {
    // Repairs done: now the crawl for the new books, if Start asked for it.
    if (afterRepair) { await chrome.storage.local.set({ afterRepair: null }); await chrome.runtime.sendMessage({ type: "batchStart", items: afterRepair.items, ...afterRepair.settings }); }
    return;
  }
  const job = q.shift();
  await chrome.storage.local.set({ repairQueue: q });
  await chrome.runtime.sendMessage({ type: "repairClear" });
  await startRepair(job.key, job.path, job.missing, true);
}
$("cleanGo").addEventListener("click", showClean);

// ---- Files with random names: find which book they are ----
async function entryBytes(file, e) {
  const h = new DataView(await file.slice(e.off, e.off + 30).arrayBuffer());
  const start = e.off + 30 + h.getUint16(26, true) + h.getUint16(28, true);
  const raw = file.slice(start, start + e.csize);
  if (e.method === 0) return new Uint8Array(await raw.arrayBuffer());
  if (e.method === 8) return new Uint8Array(await new Response(raw.stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
  throw new Error("unsupported compression");
}
function keyForId(id) {
  const low = id.toLowerCase();
  if (src() === "moodys") { const r = MOODYS_ROWS.find((x) => x[3].toLowerCase() === low); return r ? r[3] : null; }
  const it = chosenItems().find((x) => x.url.toLowerCase().includes("id=" + low));
  return it ? it.key : null;
}
function allBooks() {
  return src() === "moodys" ? MOODYS_ROWS.map((r) => ({ key: r[3], name: nameOf(r) })) : chosenItems().map((it) => ({ key: it.key, name: it.name || it.url }));
}
async function renderUnknown() {
  const box = $("unknownBox");
  const { folderInfo: f } = await chrome.storage.local.get({ folderInfo: null });
  const ids = Object.entries(folderHave).flatMap(([k, l]) => l.map(fEntry).filter((e) => e.via === "sources").map((e) => ({ k, e })));
  const found = ids.filter(({ k, e }) => norm(baseName(e.p)) !== norm((allBooks().find((b) => b.key === k) || {}).name || ""));
  const unknown = (f && f.unknown) || [];
  box.innerHTML = "";
  if (!found.length && !unknown.length) { box.classList.remove("show"); return; }
  box.classList.add("show");
  const h = document.createElement("b"); h.textContent = "Files with names that don't say which book:"; box.append(h);
  const ul = document.createElement("ul"); box.append(ul);
  const books = allBooks();
  for (const { k, e } of found) {
    const b = books.find((x) => x.key === k);
    const li = document.createElement("li");
    li.innerHTML = "";
    const t = document.createElement("div"); t.textContent = baseName(e.p);
    const w = document.createElement("div"); w.className = "keep";
    w.textContent = `✓ This is “${b ? b.name : k}” – the page links saved inside the ZIP (_sources.txt) show the book id ${e.srcId}. ${zipState(k, e).text}`;
    const row = document.createElement("div"); row.className = "btnrow";
    const rn = document.createElement("button"); rn.className = "small2"; rn.textContent = "Rename the file to the book's name";
    rn.addEventListener("click", () => renameZip(e.p, b ? b.name : k));
    row.append(rn); li.append(t, w, row); ul.append(li);
  }
  for (const z of unknown) {
    const li = document.createElement("li");
    const t = document.createElement("div"); t.textContent = baseName(z.p);
    const w = document.createElement("div"); w.className = "muted";
    const cands = z.max ? books.filter((b) => pageCounts[b.key] === z.max) : [];
    w.textContent = z.err ? "Could not read this ZIP (" + z.err + ")." :
      (z.max ? `Last page ${z.max} (${z.n} pages). ` : "No numbered pages inside. ") +
      (z.srcId ? `Book id inside: ${z.srcId} (not in this list). ` : "No book id inside. ") +
      (cands.length ? `Books with ${z.max} pages (only a hint – check the pictures): ` : (z.max ? "No book in the list has exactly this page count (Deep search fills in page counts). " : ""));
    const sel = document.createElement("select"); sel.className = "pickbook";
    const o0 = document.createElement("option"); o0.value = ""; o0.textContent = "— choose the book —"; sel.append(o0);
    for (const b of cands) { const o = document.createElement("option"); o.value = b.key; o.textContent = "★ " + b.name; sel.append(o); }
    for (const b of books) if (!cands.includes(b)) { const o = document.createElement("option"); o.value = b.key; o.textContent = b.name; sel.append(o); }
    const row = document.createElement("div"); row.className = "btnrow";
    const pv = document.createElement("button"); pv.className = "small2"; pv.textContent = "👁 Show the first pages";
    const pics = document.createElement("div"); pics.className = "pics";
    pv.addEventListener("click", () => previewZip(z.p, pics));
    const rn = document.createElement("button"); rn.className = "small2"; rn.textContent = "Rename to the chosen book";
    rn.addEventListener("click", () => { const b = books.find((x) => x.key === sel.value); if (!b) { toast("Choose the book first."); return; } renameZip(z.p, b.name); });
    row.append(pv, sel, rn);
    li.append(t, w, row, pics); ul.append(li);
  }
}
async function previewZip(path, box) {
  box.textContent = "Loading…";
  try {
    if (!zipHandles.has(path)) { const d = await dirFor(path, false); zipHandles.set(path, await d.getFileHandle(baseName(path))); }
    const file = await zipHandles.get(path).getFile();
    const ents = (await zipEntries(file)).filter((e) => /\.(jpe?g|png|gif|webp|avif|bmp)$/i.test(e.name))
      .sort((a, b) => (pageOf(a.name) || 1e9) - (pageOf(b.name) || 1e9)).slice(0, 4);
    box.textContent = "";
    for (const e of ents) {
      const fig = document.createElement("figure");
      const img = document.createElement("img"); img.src = URL.createObjectURL(new Blob([await entryBytes(file, e)]));
      img.addEventListener("click", () => window.open(img.src));
      const cap = document.createElement("figcaption"); cap.textContent = e.name;
      fig.append(img, cap); box.append(fig);
    }
    if (!ents.length) box.textContent = "No pictures inside.";
  } catch (e) { box.textContent = "Could not read: " + e.message; }
}
async function renameZip(path, bookName) {
  try {
    const dir = await dirFor(path, true);
    const base = bookName.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 150);
    // Never overwrite: add (2), (3)… if the name is taken.
    let name = base + ".zip";
    const exists = async (n) => { try { await dir.getFileHandle(n); return true; } catch { return false; } };
    for (let k = 2; await exists(name); k++) name = `${base} (${k}).zip`;
    const fh = await dir.getFileHandle(baseName(path));
    if (fh.move) await fh.move(name);
    else {
      const out = await dir.getFileHandle(name, { create: true });
      const w = await out.createWritable(); await w.write(await fh.getFile()); await w.close();
      await dir.removeEntry(baseName(path));
    }
    toast("Renamed to " + name);
    const root = await UIDB.get("dir");
    await checkFolder(root);
  } catch (e) { toast("Could not rename: " + e.message); }
}

$("repairAll").addEventListener("click", () => {
  const fixes = cleanPlan().filter((p) => p.fix);
  if (!fixes.length) { toast("No incomplete ZIPs with a known page count."); return; }
  queueRepairs(fixes);
});
