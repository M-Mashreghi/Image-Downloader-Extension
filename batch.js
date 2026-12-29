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
  try {
    const u = new URL(url);
    if (/hathitrust\.org$/.test(u.hostname) && u.pathname.startsWith("/cgi/pt")) {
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
let picked = new Set();   // htids you ticked in the list

// ---- The Moody's list with a checkbox per book ----
function shownRows() {
  const pr = priorities();
  const q = $("search").value.trim().toLowerCase();
  return MOODYS_ROWS.map((r, i) => ({ r, row: i + 1 }))
    .filter(({ r }) => pr.includes(r[0]))
    .filter(({ r, row }) => !q || (nameOf(r) + " " + r[4] + " " + row).toLowerCase().includes(q));
}
function copyName(text) {
  navigator.clipboard.writeText(text).then(() => toast("Name copied ✓")).catch(() => {
    const t = document.createElement("textarea"); t.value = text; document.body.append(t); t.select();
    try { document.execCommand("copy"); toast("Name copied ✓"); } catch {} t.remove();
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
    l.append(cb, num, nm, pri);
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
  const s = await chrome.storage.local.get({ batchDone: [] });
  doneKeys = s.batchDone;
  $("doneCount").textContent = doneKeys.length;
  $("mCount").textContent = MOODYS_ROWS.length;
}

const LABEL = { incomplete: "⚠ incomplete", queued: "waiting", loading: "opening…", waiting: "loading…", scrolling: "scrolling…", saving: "saving ZIP…", done: "✓ saved", failed: "✗ failed", skipped: "skipped" };

function render(b) {
  const list = $("items");
  if (!b || !b.items || !b.items.length) {
    const preview = chosenItems();
    const skip = $("skipDone").checked;
    const n = preview.filter((it) => !(skip && doneKeys.includes(it.key))).length;
    $("summary").textContent = `${n} books will be downloaded.`;
    list.innerHTML = "";
    return;
  }
  const c = (st) => b.items.filter((i) => i.status === st).length;
  const inc = b.items.find((i) => i.status === "incomplete");
  const state = b.running ? "Running" : b.finished ? "Finished" : inc ? "⚠ Stopped – a book did not load completely (" + inc.error + "). Change the settings if you like and press Start to redo it from page 1. Status" : "Paused";
  $("summary").textContent = `${state} – ${c("done")} saved, ${c("failed")} failed, ${b.items.length - c("done") - c("failed")} left of ${b.items.length}.`;
  list.innerHTML = "";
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
    if (it.pages) { const pg = document.createElement("span"); pg.className = "pg"; pg.textContent = " (" + it.pages + ")"; li.append(pg); }
    if (it.error) { const e = document.createElement("span"); e.className = "err"; e.textContent = " – " + it.error; li.append(e); }
    if (it.file) li.title = it.file;
    list.append(li);
  });
  const active = list.querySelector(".active");
  if (active) active.scrollIntoView({ block: "nearest" });
}

async function load() {
  await refreshCounts();
  picked = new Set((await chrome.storage.local.get({ batchPick: [] })).batchPick);
  renderPick();
  const s = await chrome.storage.local.get({ batch: null, batchSettings: null });
  if (s.batchSettings) {
    $("speed").value = s.batchSettings.speed; $("wait").value = s.batchSettings.wait; $("gap").value = s.batchSettings.gap;
  }
  if (location.hash === "#dynamic") $("speed").value = "dynamic";
  showDyn();
  render(s.batch);
}

$("start").addEventListener("click", async () => {
  const s = await chrome.storage.local.get({ batch: null });
  // A paused run continues where it stopped.
  if (s.batch && s.batch.items && !s.batch.finished && !s.batch.running) {
    await chrome.runtime.sendMessage({ type: "batchResume" });
    return;
  }
  if (s.batch && s.batch.running) return;
  const skip = $("skipDone").checked;
  const items = chosenItems().filter((it) => !(skip && doneKeys.includes(it.key)))
    .map((it) => ({ ...it, status: "queued" }));
  if (!items.length) { $("summary").textContent = src() === "moodys" && !picked.size ? "Tick the books you want in the list first." : "Nothing to download – check the list or untick “Skip books already downloaded”."; return; }
  const settings = { speed: $("speed").value, wait: Math.max(3, +$("wait").value || 10), gap: Math.max(0, +$("gap").value || 0) };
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
  if (ch.batchDone) { await refreshCounts(); renderPick(); }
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
chrome.storage.local.get({ dynamicCfg: DYN_DEFAULT }).then((st) => { fillDyn({ ...DYN_DEFAULT, ...st.dynamicCfg }); showDyn(); });
for (const id of Object.values(DYN_FIELDS)) $(id).addEventListener("change", () => chrome.storage.local.set({ dynamicCfg: readDyn() }));
$("dReset").addEventListener("click", () => { fillDyn(DYN_DEFAULT); chrome.storage.local.set({ dynamicCfg: DYN_DEFAULT }); });
$("speed").addEventListener("change", showDyn);
if (location.hash === "#dynamic") { $("speed").value = "dynamic"; showDyn(); }
