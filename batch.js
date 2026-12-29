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
let pageCounts = {};   // key -> number of pages (or "?"), from deep search
let folderHave = {};   // key -> [zip files found in the checked folder]
// A book counts as downloaded unless every ZIP of it in the folder is incomplete
// (those are downloaded again).
const isDone = (key) => {
  const f = folderHave[key];
  if (f && f.length && f.every((e) => zipState(key, e).bad)) return false;
  return doneKeys.includes(key) || !!(f && f.length);
};
const fEntry = (e) => (typeof e === "string" ? { p: e } : e);
// Is this ZIP complete? Compares the caption numbers inside with the book's page count.
function zipState(key, e) {
  e = fEntry(e);
  const exp = typeof pageCounts[key] === "number" ? pageCounts[key] : 0;
  if (e.err) return { text: "could not read ZIP", cls: "unknown" };
  if (e.max == null) return { text: "not checked", cls: "unknown" };
  if (!e.max) return { text: "no captionN pages inside", cls: "unknown" };
  const miss = e.miss || 0;
  if (exp) {
    if (e.max >= exp && !miss) return { text: `✓ complete ${e.max}/${exp}`, cls: "good", good: true };
    const lost = Math.max(0, exp - e.n);
    const list = (e.missList || []).slice();
    for (let i = e.max + 1; i <= exp && list.length < 10; i++) list.push(i);
    return { text: `⚠ ${e.n}/${exp} pages` + (lost ? ` – ${lost} missing` : ""), cls: "bad", bad: true, list };
  }
  if (miss) return { text: `⚠ last page ${e.max}, ${miss} missing in between`, cls: "bad", bad: true, list: e.missList };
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

const LABEL = { incomplete: "⚠ incomplete", queued: "waiting", loading: "opening…", waiting: "loading…", scrolling: "scrolling…", saving: "saving ZIP…", done: "✓ saved", failed: "✗ failed", skipped: "skipped" };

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
    if (!it.pages && typeof pageCounts[it.key] === "number") { const pg = document.createElement("span"); pg.className = "pg"; pg.textContent = " (" + pageCounts[it.key] + " pages)"; li.append(pg); }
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
  renderScan((await chrome.storage.local.get({ scan: null })).scan);
  showFolder();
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
  const items = chosenItems().filter((it) => !(skip && isDone(it.key)))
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
  if (ch.batchDone || ch.pageCounts || ch.folderHave) { await refreshCounts(); renderPick(); showFolder(); }
  if (ch.scan) renderScan(ch.scan.newValue);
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
async function zipNames(file) {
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
  const dec = new TextDecoder(), names = [];
  for (let i = 0; i + 46 <= cd.byteLength && cd.getUint32(i, true) === 0x02014b50;) {
    const nl = cd.getUint16(i + 28, true), xl = cd.getUint16(i + 30, true), cl = cd.getUint16(i + 32, true);
    names.push(dec.decode(new Uint8Array(cd.buffer, i + 46, nl)));
    i += 46 + nl + xl + cl;
  }
  return names;
}
// Highest captionN in the ZIP, how many distinct pages, and gaps below the highest.
async function zipPages(path) {
  try {
    const names = await zipNames(await zipHandles.get(path).getFile());
    const nums = new Set();
    for (const n of names) { const m = n.match(/(?:^|\/)caption(\d+)\.\w+$/i); if (m) nums.add(+m[1]); }
    const max = nums.size ? Math.max(...nums) : 0, missList = [];
    let miss = 0;
    for (let i = 1; i <= max; i++) if (!nums.has(i)) { miss++; if (missList.length < 10) missList.push(i); }
    return { p: path, max, n: nums.size, miss, missList };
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
  folderHave = have;
  const twice = Object.values(have).filter((a) => a.length > 1).length;
  const info = { folder: dir.name, files: files.length, books: Object.keys(have).length, twice, unmatched: unmatched.slice(0, 200), unmatchedCount: unmatched.length, at: Date.now() };
  await chrome.storage.local.set({ folderHave, folderInfo: info });
  showFolder();
}
function pageSummary() {
  let good = 0, bad = 0, open = 0;
  for (const [k, list] of Object.entries(folderHave)) {
    const st = list.map((e) => zipState(k, e));
    if (st.some((x) => x.good)) good++; else if (st.every((x) => x.bad)) bad++; else open++;
  }
  return `. Pages: ${good} complete, ${bad} incomplete (these will be downloaded again)` + (open ? `, ${open} not known yet (run Deep search for their page count)` : "");
}
async function showFolder() {
  const { folderInfo: f } = await chrome.storage.local.get({ folderInfo: null });
  const handle = await UIDB.get("dir").catch(() => null);
  $("folderAgain").hidden = !handle; $("folderForget").hidden = !f;
  const el = $("folderStatus");
  if (!f) { el.textContent = ""; el.title = ""; return; }
  el.textContent = `📁 “${f.folder}”: ${f.files} ZIP files – ${f.books} books in the list already have a ZIP` +
    (f.twice ? `, ${f.twice} of them more than once` : "") +
    pageSummary() +
    (f.unmatchedCount ? `. ${f.unmatchedCount} files did not match any book (for example files with random names) – hover here to see them.` : ".");
  el.title = f.unmatched.join("\n");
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
    m.append(row);
  }
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  m.style.top = (window.scrollY + r.bottom + 4) + "px";
  m.style.left = Math.max(8, window.scrollX + r.right - m.offsetWidth) + "px";
}
