// Fetches every collected image, names them 1, 2, 3… and saves one ZIP.
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const SKIP_SMALL = params.get("skipSmall") === "1";
const AUTO = params.get("auto") === "1";                 // started by auto-scroll "download & close"
const BATCH = params.get("batch") === "1";               // part of a batch crawl
const CLOSE_TAB = parseInt(params.get("closeTab") || "", 10);
const TAB = /^book:/.test(params.get("tab") || "") ? params.get("tab") : parseInt(params.get("tab") || "", 10);   // whose images: each tab has its own
const NO_TAB = typeof TAB === "number" && isNaN(TAB);
const KEEP = params.get("keep") === "1";                 // don't empty the collection afterwards
const EXPECTED = parseInt(params.get("expected") || "", 10) || 0;   // the book's page count, if known
const cleanName = (v) => (v || "").replace(/\.zip$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 100);
// "#12 (p.4) - Book name - Full View | HathiTrust Digital Library" -> "Book name"
const bookTitle = (t) => (t || "").replace(/^#\d+(\s*\([^)]*\))?\s+-\s+/, "").split(/\s+[|–—]\s+/)[0].replace(/\s*-\s*(Full|Search[- ]?Only|Limited) View\s*$/i, "").replace(/[.\s…]+$/, "");
const TITLE = cleanName(bookTitle(params.get("title"))).slice(0, 80);
const MARK = cleanName(params.get("mark"));                 // "(incomplete, 11 of 12 pages)"
const NAME = [cleanName(params.get("name")), MARK].filter(Boolean).join(" ");   // the name typed in the popup, or the book's name
const MIN_SIDE = 50;
const CONCURRENCY = 6;

const TYPE_EXT = {
  "image/jpeg": "jpg", "image/jpg": "jpg", "image/pjpeg": "jpg", "image/png": "png", "image/gif": "gif",
  "image/webp": "webp", "image/avif": "avif", "image/svg+xml": "svg", "image/bmp": "bmp",
  "image/x-icon": "ico", "image/vnd.microsoft.icon": "ico", "image/tiff": "tiff", "image/apng": "png",
  "image/heic": "heic", "image/heif": "heif", "image/jxl": "jxl"
};

function sniff(b) {
  const h = (i) => b[i];
  if (h(0) === 0xff && h(1) === 0xd8 && h(2) === 0xff) return "jpg";
  if (h(0) === 0x89 && h(1) === 0x50 && h(2) === 0x4e && h(3) === 0x47) return "png";
  if (h(0) === 0x47 && h(1) === 0x49 && h(2) === 0x46) return "gif";
  if (h(0) === 0x52 && h(1) === 0x49 && h(2) === 0x46 && h(3) === 0x46 && h(8) === 0x57 && h(9) === 0x45) return "webp";
  if (h(4) === 0x66 && h(5) === 0x74 && h(6) === 0x79 && h(7) === 0x70) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    if (brand.startsWith("avi")) return "avif";
    if (brand.startsWith("hei") || brand.startsWith("mif")) return "heic";
  }
  if (h(0) === 0x42 && h(1) === 0x4d) return "bmp";
  if (h(0) === 0 && h(1) === 0 && h(2) === 1 && h(3) === 0) return "ico";
  const head = new TextDecoder().decode(b.slice(0, 512)).trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "svg";
  return null;
}

function extFromUrl(url) {
  try {
    const m = new URL(url).pathname.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
    if (m && ["jpg","jpeg","png","gif","webp","avif","svg","bmp","ico","tiff","tif","heic","jxl"].includes(m[1]))
      return m[1] === "jpeg" ? "jpg" : m[1];
  } catch {}
  return null;
}

async function tooSmall(blob, ext) {
  if (ext === "svg") return false;
  try {
    const bmp = await createImageBitmap(blob);
    const small = bmp.width < MIN_SIDE || bmp.height < MIN_SIDE;
    bmp.close();
    return small;
  } catch { return false; }
}

async function fetchImage(item) {
  if (item.stored) {
    const rec = await DB.get(item.stored);
    if (!rec) throw new Error("saved copy missing");
    const bytes = new Uint8Array(rec.data);
    const ext = sniff(bytes) || TYPE_EXT[rec.type] || "png";
    if (SKIP_SMALL && await tooSmall(new Blob([bytes]), ext)) return { skipped: true };
    return { bytes, ext };
  }
  const res = await fetch(item.url, { credentials: "include", cache: "force-cache", referrer: item.page || "about:client" })
    .catch(() => fetch(item.url, { cache: "force-cache" }));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!bytes.length) throw new Error("empty response");
  const ext = sniff(bytes) || TYPE_EXT[type] || extFromUrl(item.url);
  if (!ext) throw new Error(`not an image (${type || "unknown type"})`);
  if (SKIP_SMALL && await tooSmall(new Blob([bytes]), ext)) return { skipped: true };
  return { bytes, ext };
}

function stamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

async function run() {
  let { images } = await chrome.runtime.sendMessage({ type: "getImages", tabId: NO_TAB ? null : TAB });
  // A whole book: its pages in order, without the website's own logos and icons.
  const pageOf = (im) => { const m = (im.name || "").match(/^caption(\d+)$/); return m ? +m[1] : 0; };
  if (AUTO && (EXPECTED || KEEP)) images = images.filter(pageOf).sort((a, b) => pageOf(a) - pageOf(b));
  const total = images.length;
  if (!total) { $("status").textContent = "No images collected yet."; return batchReport(false, "no images were collected"); }

  const results = new Array(total);
  let next = 0, finished = 0;
  const failed = [];
  let skipped = 0;

  async function worker() {
    while (next < total) {
      const i = next++;
      try {
        const r = await fetchImage(images[i]);
        if (r.skipped) skipped++; else results[i] = r;
      } catch (e) {
        failed.push(`${images[i].url}  ->  ${e.message}`);
      }
      finished++;
      $("status").textContent = `Downloading images… ${finished} / ${total}`;
      $("bar").style.width = `${(finished / total) * 100}%`;
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, worker));

  // Never save a book as finished when a page couldn't be read back from the disk.
  if (AUTO && EXPECTED) {
    const got = new Set();
    images.forEach((im, i) => { if (results[i] && pageOf(im) <= EXPECTED) got.add(pageOf(im)); });
    if (got.size < EXPECTED) {
      const why = `${EXPECTED - got.size} of ${EXPECTED} pages could not be read back`;
      $("status").textContent = `Not saved: ${why}. Nothing was closed or cleared.`;
      $("detail").textContent = failed.slice(0, 20).join("\n");
      return batchReport(false, why);
    }
  }

  $("status").textContent = "Creating ZIP…";
  const zip = new ZipWriter();
  const index = [];
  const used = new Set();
  let n = 0, num = 0;
  for (let i = 0; i < total; i++) {
    const r = results[i];
    if (!r) continue;
    n++;
    // Named images (aria-labelledby, e.g. caption492.jpg) keep their name; others get 1, 2, 3...
    let base = images[i].name;
    if (!base) { do { base = String(++num); } while (used.has(`${base}.${r.ext}`)); }
    let name = `${base}.${r.ext}`;
    for (let k = 2; used.has(name); k++) name = `${base}_${k}.${r.ext}`;
    used.add(name);
    zip.add(name, r.bytes);
    index.push(`${name}\t${images[i].stored ? (images[i].source || "(image made inside the page, blob:)") : images[i].url.startsWith("data:") ? "(embedded data image)" : images[i].url}\t${images[i].page}`);
  }
  if (!n) {
    $("status").textContent = "None of the images could be downloaded.";
    batchReport(false, "none of the images could be downloaded");
    $("detail").textContent = failed.slice(0, 20).join("\n");
    return;
  }
  zip.add("_sources.txt", new TextEncoder().encode("file\timage url\tfound on page\n" + index.join("\n") + "\n"));
  if (failed.length) zip.add("_failed.txt", new TextEncoder().encode(failed.join("\n") + "\n"));

  const blob = zip.finish();
  const url = URL.createObjectURL(blob);
  let filename = NAME ? `${NAME}.zip` : TITLE ? `${TITLE}.zip` : `images_${stamp()}.zip`;
  if (AUTO) return autoSave(url, filename, n);
  // chrome.downloads keeps the exact name (including Persian/Arabic letters).
  if (!(await saveZip(url, filename))) return;
  filename = savedName || filename;

  const mb = (blob.size / 1048576).toFixed(1);
  $("status").textContent = `Done! ${n} images saved to ${filename} (${mb} MB).`;
  $("detail").textContent = [
    skipped ? `${skipped} tiny images skipped.` : "",
    failed.length ? `${failed.length} could not be downloaded (listed in _failed.txt).` : ""
  ].filter(Boolean).join(" ");
  const done = $("done");
  const again = document.createElement("a");
  again.href = url; again.download = filename; again.textContent = "Download again";
  done.appendChild(again);
  done.style.display = "block";
}

// Saves the ZIP, named after the typed name or the book title, without asking.
// If neither is known, Chrome's Save As box opens so you can name it.
// Returns the download id, or null if you cancelled.
let savedName = "";
async function saveZip(url, filename) {
  // Only ask when we don't know a good name (no typed name and no book title).
  const askName = !NAME && !TITLE;
  // If Chrome refuses a name, try simpler versions so saving (and the automatic
  // close afterwards) never gets stuck on the file name.
  const simple = filename.replace(/\.zip$/i, "").replace(/\.{2,}|…/g, " ").replace(/['`’]/g, "").replace(/[^\p{L}\p{N} _().,-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60) + (MARK ? " (incomplete)" : "");
  const tries = [...new Set([filename, simple ? simple + ".zip" : "", `book_${stamp()}.zip`].filter(Boolean))];
  let lastError = "";
  for (const name of tries) {
    try {
      // chrome.downloads keeps the exact name (including Persian/Arabic letters).
      if (!askName) await chrome.runtime.sendMessage({ type: "expectName", url, filename: name }).catch(() => {});
      const id = await chrome.downloads.download({ url, filename: name, conflictAction: "uniquify", saveAs: askName });
      savedName = name;
      return id;
    } catch (e) {
      lastError = e.message || String(e);
      if (/cancel/i.test(lastError)) {
        $("status").textContent = "Saving was cancelled. Nothing was closed or cleared.";
        return null;
      }
    }
  }
  $("status").textContent = "Chrome could not save the ZIP: " + lastError;
  return null;
}

// Save, wait until the file is fully written, then clear the
// list (ready for the next book) and close the scrolled page and this tab.
async function autoSave(url, filename, n) {
  $("status").textContent = `Saving ${filename}…`;
  const id = await saveZip(url, filename);
  if (!id) return batchReport(false, $("status").textContent);
  filename = savedName || filename;
  const state = await new Promise((resolve) => {
    const check = (d) => {
      if (d.id !== id || !d.state) return;
      const s = d.state.current;
      if (s === "complete" || s === "interrupted") { chrome.downloads.onChanged.removeListener(check); resolve(s); }
    };
    chrome.downloads.onChanged.addListener(check);
    chrome.downloads.search({ id }).then(([d]) => d && check({ id, state: { current: d.state } }));
  });
  if (state !== "complete") {
    if (BATCH) return batchReport(false, "the download was interrupted");
    $("status").textContent = "The download was interrupted. Nothing was closed or cleared.";
    return;
  }
  $("status").textContent = `Done! ${n} images saved to ${filename}. Closing…`;
  if (!KEEP) await chrome.runtime.sendMessage({ type: "clear", tabId: NO_TAB ? null : TAB });
  if (BATCH) return batchReport(true, filename);
  if (CLOSE_TAB) await chrome.tabs.remove(CLOSE_TAB).catch(() => {});
  setTimeout(async () => {
    const me = await chrome.tabs.getCurrent();
    if (me) chrome.tabs.remove(me.id);
  }, 1500);
}

// In a batch crawl, tell the background how this book went, then close this tab.
async function batchReport(ok, info) {
  if (!BATCH) return;
  await chrome.runtime.sendMessage(ok ? { type: "batchDone", ok: true, file: info } : { type: "batchDone", ok: false, error: info });
  setTimeout(async () => { const me = await chrome.tabs.getCurrent(); if (me) chrome.tabs.remove(me.id); }, 1500);
}

run().catch((e) => { $("status").textContent = "Something went wrong: " + e.message; batchReport(false, e.message); });
