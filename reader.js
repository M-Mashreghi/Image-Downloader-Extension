// Image Collector - books on HathiTrust, saved page by page.
//
// HathiTrust's own reader only loads pages while its tab is in front of you, and
// a page that failed to load once can't load again until the book is reopened.
// So instead of scrolling the reader, this asks for one page picture at a time -
// the same picture from the same address the reader shows - waits until that page
// is safely stored, and only then goes on to the next one.
//
// It stays inside the limit the site states in its own answers (50 requests a
// minute), waits when the site says to wait, and stops when the site wants to
// check that you're human: only you can pass that.
const ICReader = (() => {
  // Speeds are given in pixels per second, like auto-scroll; a page is about this tall in the reader.
  const PAGE_PX = 770;
  const SPEEDS = { veryslow: 60, slow: 120, slownormal: 200, normal: 300, normalfast: 480, fast: 700 };
  const DYN_DEFAULT = { min: 100, max: 330, runMin: 3, runMax: 9, stopPct: 20, stopMin: 1, stopMax: 3.5 };
  const RATE_GAP = 1.2;                              // seconds between pages at the site's stated limit (50 a minute)
  const TRIES = 3;                                   // tries for one page before it's put aside
  const ROUNDS = 3;                                  // pages put aside are tried again after the rest of the book
  const LIMIT_WAITS = [60, 120, 240, 480, 900];      // seconds, when the site limits us without saying until when
  const TROUBLE_WAITS = [60, 120, 240, 480, 900];    // seconds, when five pages in a row fail
  const HANDS_OFF = 30000;                           // ms the book isn't scrolled for you after you scrolled it yourself
  const CHECK = /just a moment|attention required|checking your browser|verify you are human|security verification/i;

  let run = null;          // the run in this tab, if any
  let cachedBook;

  // ---- What the page says about the book ----
  function book() {
    if (cachedBook !== undefined) return cachedBook;
    if (window !== window.top || !/^\/cgi\/pt\b/.test(location.pathname)) return (cachedBook = null);
    for (const s of document.scripts) {
      const t = s.textContent || "";
      if (!t.includes("HT.params")) continue;
      const num = (re) => +((t.match(re) || [])[1]) || 0;
      const total = num(/HT\.params\.totalSeq\s*=\s*["']?(\d+)/);
      const inLink = new URL(location.href.replace(/;/g, "&")).searchParams.get("id") || "";
      const id = (t.match(/HT\.params\.id\s*=\s*(["'])(.+?)\1/) || [])[2] || inLink;
      // id: for asking pictures; key: as written in the link, which is how the background knows the book.
      // open: false when the site only lets you search in this book.
      if (total && id) return (cachedBook = { id, key: inLink || id, total, open: !/HT\.params\.finalAccessAllowed\s*=\s*false/.test(t), pageHeight: num(/HT\.params\.defaultImage\.height\s*=\s*["']?(\d+)/) || 913 });
    }
    return (cachedBook = null);
  }

  // The reader asks for a picture just tall enough for its window. Ask for the same size, but
  // never less than its normal (100%) size: in a small window its pictures are too small to read.
  function height() { return Math.max(readerHeight(), book().pageHeight); }
  function readerHeight() {
    for (const e of performance.getEntriesByType("resource")) {
      if (!e.name.includes("/cgi/imgsrv/image?")) continue;
      const h = +new URL(e.name).searchParams.get("height");
      if (h > 200) return h;
    }
    const base = book().pageHeight, want = Math.ceil(Math.max(0, (window.innerHeight || 0) - 64) * 0.9) || base;
    const sizes = [0.5, 0.75, 1, 1.5, 2, 2.5, 3, 3.5, 4].map((f) => base * f);
    return Math.ceil(Math.ceil(sizes.find((v) => want <= v) || sizes[sizes.length - 1]) * (window.devicePixelRatio || 1));
  }
  const plainId = (id) => encodeURIComponent(id).replace(/%24/g, "$").replace(/%3A/gi, ":").replace(/%2F/gi, "/");
  function pictureUrl(n, h) {
    const u = new URL(location.origin + "/cgi/imgsrv/image");
    u.searchParams.set("id", book().id); u.searchParams.set("seq", n); u.searchParams.set("height", h);
    return u.href;
  }
  const pageUrl = (n) => `${location.origin}/cgi/pt?id=${plainId(book().key)}&seq=${n}`;

  // ---- Talking to the extension's background ----
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; } };
  async function tell(msg) {
    if (!alive()) return null;                       // the extension was updated or reloaded: this copy is cut off
    try { return await chrome.runtime.sendMessage(msg); } catch { return null; }
  }

  // Waits are timed by the background: Chrome slows down timers in tabs you aren't looking at.
  async function wait(me, ms, note, until) {
    const end = Date.now() + ms;
    while (!me.stop) {
      const left = end - Date.now();
      if (left <= 0) return;
      const step = Math.min(15000, left), t = Date.now();
      if (note) { show(me, note, "wait"); beat(me, note, until || end); }
      await Promise.race([
        me.stopped,
        tell({ type: "wait", ms: step }).then((r) => (r && r.ok ? 0 : new Promise((ok) => setTimeout(ok, step)))),
        new Promise((ok) => setTimeout(ok, step + 5000))
      ]);
      if (Date.now() - t < 5) await new Promise((ok) => setTimeout(ok, 50));
    }
  }

  // ---- Pace ----
  const rnd = (a, b) => a + Math.random() * Math.max(0, b - a);
  function gapMs(me) {
    let s;
    if (me.speed === "dynamic") {
      const c = { ...DYN_DEFAULT, ...(me.dyn || {}) }, now = Date.now();
      let stop = 0;
      if (now >= (me.phaseEnd || 0)) {
        if (Math.random() * 100 < c.stopPct) stop = rnd(c.stopMin, c.stopMax);
        me.px = rnd(c.min, c.max);
        me.phaseEnd = now + (stop + rnd(c.runMin, c.runMax)) * 1000;
      }
      s = PAGE_PX / Math.max(5, me.px) + stop;
    } else s = PAGE_PX / (SPEEDS[me.speed] || SPEEDS.normal);
    return Math.max(s, me.siteGap) * 1000;           // never quicker than the site's own limit
  }

  // The site states its limit, and how much of it is used up, with every picture. That goes up with
  // each picture (more for larger ones) and down by itself with time. So: full pace until half of it is
  // used up, then slower the more is used up. It settles where as much goes down as comes on top.
  function heed(me, h) {
    const m = /(\d+)\s*requests?\s*\/\s*(\d*)\s*(s|m|h)/i.exec(h.get("x-choke-rate") || "");
    if (m && +m[1]) me.rateGap = ({ s: 1, m: 60, h: 3600 }[m[3].toLowerCase()] * (+m[2] || 1)) / +m[1];
    const used = parseFloat(h.get("x-choke-debt")) || 0, max = parseFloat(h.get("x-choke-max")) || 0;
    me.siteGap = Math.max(me.rateGap * (1 + (max ? 16 * Math.max(0, used / max - 0.5) : 0)), me.gentle || 0);
  }

  // How long the site wants us to stay away (ms), or 0 if it doesn't say.
  function askedToWait(h) {
    const ra = (h.get("retry-after") || "").trim();
    if (/^\d+$/.test(ra)) return +ra * 1000;
    if (ra && Date.parse(ra)) return Date.parse(ra) - Date.now();
    const until = (h.get("x-choke-until") || "").trim(), now = (h.get("x-choke-now") || "").trim();
    if (/^\d{9,}(\.\d+)?$/.test(until)) return (+until > 1e12 ? +until : +until * 1000) - Date.now();
    const at = (s) => Date.parse(s.replace(" ", "T"));
    // Both are in the site's own time zone, so compare them with each other.
    if (until && now && at(until) && at(now)) return at(until) - at(now);
    return 0;
  }

  // One request at a time over all tabs that save a book, so that together they stay
  // inside the site's limit too. Resolves when it's this tab's turn, with a function that ends it.
  const turn = () => new Promise((ok) => {
    try { navigator.locks.request("image-collector-turn", () => new Promise((end) => ok(end))).catch(() => ok(() => {})); } catch { ok(() => {}); }
  });

  // ---- One page ----
  async function ask(me, n, fresh) {
    if (navigator.onLine === false) return { kind: "offline" };
    const endTurn = await turn();
    if (me.stop) { endTurn(); return { kind: "stopped" }; }
    me.askedAt = Date.now();
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 90000);
    const url = pictureUrl(n, me.height);
    try {
      const r = await fetch(url, { credentials: "same-origin", signal: ctl.signal, cache: fresh ? "reload" : "default" });
      heed(me, r.headers);
      const type = r.headers.get("content-type") || "";
      if (r.status === 429) return { kind: "limit", wait: askedToWait(r.headers) };
      if (r.headers.get("cf-mitigated")) return { kind: "check" };
      if (r.status === 403 || r.status === 401) return { kind: CHECK.test((await r.text().catch(() => "")).slice(0, 20000)) ? "check" : "refused" };
      if (!/^image\//i.test(type)) {
        if (CHECK.test((await r.text().catch(() => "")).slice(0, 20000))) return { kind: "check" };
        return { kind: "trouble", why: r.ok ? "the site sent something else than a picture" : "error " + r.status };
      }
      if (!r.ok) return { kind: "trouble", why: "error " + r.status };
      if (r.headers.get("x-hathitrust-access") === "deny") return { kind: "denied" };
      const blob = await r.blob();
      // Make sure it's a whole picture, not one that was cut off on the way.
      const pic = blob.size ? await createImageBitmap(blob).catch(() => null) : null;
      if (!pic) return { kind: "trouble", why: "the picture arrived damaged", damaged: true };
      me.steady = pic.width / 340;                   // seconds a page takes in the long run: a picture 680 wide counts as one, and half a one is forgotten every second
      pic.close();
      return { kind: "ok", blob, url, headers: [...r.headers].filter(([k]) => /^x-(image|choke|hathitrust-access)/.test(k)) };
    } catch (e) {
      return { kind: "trouble", why: ctl.signal.aborted ? "no answer" : "the connection failed" };
    } finally {
      clearTimeout(timer);
      wait(me, me.siteGap * 1000 - (Date.now() - me.askedAt)).then(endTurn);
    }
  }

  const toDataUrl = (blob) => new Promise((ok, no) => {
    const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = () => no(f.error); f.readAsDataURL(blob);
  });

  // Returns "ok", "no" (put aside) or "stop".
  async function getPage(me, n) {
    me.page = n;
    let tries = 0, fresh = false, storeFails = 0;
    while (!me.stop) {
      const a = await ask(me, n, fresh);
      if (me.stop) return "stop";
      if (a.kind !== "limit") me.limits = 0;
      if (a.kind === "ok") {
        const r = await tell({ type: "foundBlob", dataUrl: await toDataUrl(a.blob), name: "caption" + n,
          source: `${location.origin}/cgi/imgsrv/image?id=${plainId(book().id)}&seq=${n}&height=${me.height}`, at: pageUrl(n) });
        if (r && r.ok) { picture(me, a.blob); follow(me, n, a); return "ok"; }
        if (!alive()) { end(me, "The extension was updated. Reload this page (F5) and start again – it goes on from here.", "stop"); return "stop"; }
        if (r && r.why === "otherBook") { end(me, "This tab is used for another book now. Reload the page (F5) to go on here.", "stop"); return "stop"; }
        if (r && r.why === "off") { await wait(me, 3000, "Collecting is switched off. Turn it on in the extension's popup to go on."); continue; }
        if (r && r.why === "otherTab") { await wait(me, 5000, "Another tab is being saved right now. This one goes on after that."); continue; }
        if (r && r.why === "site") { await wait(me, 5000, "“Only from this website” is set to another site in the popup. Untick it to go on."); continue; }
        if (++storeFails >= 5) { end(me, "Page " + n + " could not be stored" + (r && r.error ? " (" + r.error + ")" : "") + ". Is the disk full? What's collected is kept.", "stop"); await tell({ type: "pagesStopped", why: "pages could not be stored – is the disk full?" }); return "stop"; }
        await wait(me, 2000 * storeFails, "Storing page " + n + "…");
        continue;
      }
      if (a.kind === "offline") { await wait(me, 5000, "No internet connection. It goes on by itself when you're online again."); continue; }
      if (a.kind === "limit") {
        // The site says "too many requests": stay away as long as it asks, then go on more gently.
        const s = a.wait > 0 ? a.wait + 5000 : LIMIT_WAITS[Math.min(me.limits || 0, LIMIT_WAITS.length - 1)] * 1000;
        const ms = Math.min(12 * 3600e3, Math.max(30000, s));
        me.limits = (me.limits || 0) + 1;
        me.quietUntil = Date.now() + ms;
        me.gentle = Math.min(8, Math.max(me.gentle || 0, me.rateGap) * 1.5);
        me.siteGap = Math.max(me.siteGap, me.gentle);
        const t = new Date(Date.now() + ms);
        await wait(me, ms, `The site asked to slow down. Nothing is asked from it until ${t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}, then it goes on at page ${n}.`, +t);
        continue;
      }
      if (a.kind === "check" || a.kind === "refused") {
        const r = await tell({ type: "needCheck", kind: a.kind }), refused = a.kind === "refused";
        if (r && r.gaveUp) { end(me, `The site keeps refusing this book's pages. ${me.have.size} pages are kept.`, "stop"); return "stop"; }
        end(me, r && r.reopen
          ? (refused ? `The site refused page ${n}. ` : "The site wants to check that you're human. ") + "The book opens again " + (r.inSec > 5 ? "in " + Math.round(r.inSec / 60) + " min" : "now") + "; if a check appears, please pass it. Saving goes on by itself."
          : refused ? `The site refused page ${n}. Wait a while, reload this page (F5) and start again – it goes on from there.`
          : `The site wants to check that you're human. Reload this page (F5), pass the check, then start again – it goes on from page ${n}.`, "check");
        return "stop";
      }
      if (a.kind === "denied") { me.denied.add(n); toHook({ do: "site", seq: n }); return "no"; }
      me.why.set(n, a.why);
      fresh = !!a.damaged;
      if (++tries >= TRIES) return "no";
      await wait(me, tries * 4000, `Page ${n}: ${a.why}. Trying again…`);
    }
    return "stop";
  }

  // ---- The book scrolls along (only to look at: saving doesn't need it) ----
  // Whatever the reader shows it would ask from the site again. page-hook.js holds those requests
  // back while a book is being saved and asks here ("wants"); the answer is the saved picture.
  const toHook = (m) => window.postMessage({ __imageCollector: "along", ...m }, location.origin);
  const hush = (me) => Date.now() < (me.quietUntil || 0);   // the site said to stay away: nothing at all is asked from it
  function setAlong(me, on) {
    me.along = on && me.kind !== "repair";           // a repair needs only a few pages, but the reader would load their neighbours too
    toHook(me.along ? { do: "on" } : { do: "off", quiet: hush(me) });
    if (me.ui) { me.ui.along.checked = me.along; me.ui.waits.textContent = ""; }
    me.handsOff = 0;
    if (me.along && me.shown) moveTo(me, me.shown);
  }
  // Page n was just saved: show it.
  function follow(me, n, a) {
    me.recent.set(n, { blob: a.blob, headers: a.headers });
    if (me.recent.size > 8) me.recent.delete(me.recent.keys().next().value);
    me.shown = n;
    if (!me.along) return;
    toHook({ do: "page", seq: n, ...me.recent.get(n) });
    moveTo(me, n);
  }
  function moveTo(me, n) {
    if (document.hidden || Date.now() < me.handsOff) return;
    const el = document.querySelector(`.page.image[data-seq="${n}"]`);   // not in the plain-text view
    let box = el && el.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    if (!box || box.dataset.view === "thumb") return;
    toHook({ do: "moves" });
    if (me.ui) me.ui.waits.textContent = "";
    const way = el.getBoundingClientRect().top - box.getBoundingClientRect().top - 6;
    if (Math.abs(way) > 3) box.scrollBy({ top: way, behavior: Math.abs(way) > box.clientHeight * 3 ? "instant" : "smooth" });
    me.box = box; me.movedAt = Date.now();
  }
  window.addEventListener("message", async (e) => {
    const d = e.data, me = run;
    if (e.source !== window || !d || d.__imageCollector !== "wants") return;
    const n = +d.seq, answer = (a) => toHook(a ? { do: "page", seq: n, ...a } : { do: "site", seq: n });
    if (!me || me.over || !me.along) return answer();
    if (d.height > me.height * 1.3 && Date.now() < me.handsOff) return answer();      // you zoomed in to read: that needs a larger picture
    if (me.recent.has(n)) return answer(me.recent.get(n));
    if (me.have.has(n)) return answer(await fromStore(n));                           // saved earlier
    if (!me.next || !me.next.includes(n)) answer();                                  // else it's one of the next pages, and gets its picture when that is saved
  });
  async function fromStore(n) {
    const r = await tell({ type: "savedPage", n });
    if (!r || !r.data) return null;
    return { blob: new Blob([Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))], { type: r.mime }), headers: [["x-choke-allowed", "1"]] };
  }
  // You scroll or press a key yourself: the book is yours for half a minute.
  function yours(e) {
    const me = run;
    if (!me || me.over || !me.along || !e.isTrusted || (me.ui && e.target === me.ui.host)) return;
    if (e.type === "keydown" && !/^(Arrow|Page|Home|End|Enter| )/.test(e.key)) return;
    if (e.type === "mousedown" && !(e.target instanceof Element && (e.target.closest("button, a, input, select, summary") || e.target.matches("main, html")))) return;   // main: its scroll bar
    if (me.box && Date.now() - me.movedAt < 1500) me.box.scrollTo({ top: me.box.scrollTop, behavior: "instant" });   // stop where it is: Chrome ignores your wheel until a smooth scroll is over
    if (Date.now() >= me.handsOff) { toHook({ do: "still" }); if (me.ui) me.ui.waits.textContent = " (waits while you scroll)"; }
    me.handsOff = Date.now() + HANDS_OFF;
  }
  if (location.pathname.startsWith("/cgi/pt")) {
    for (const t of ["wheel", "touchmove", "mousedown", "keydown"]) window.addEventListener(t, yours, { capture: true, passive: true });
    document.addEventListener("visibilitychange", () => { if (run && !run.over && run.along && run.shown) moveTo(run, run.shown); });   // back in this tab: go to where it is now
    try { chrome.storage.onChanged.addListener((ch) => { if (ch.along && run && !run.over) setAlong(run, ch.along.newValue !== false); }); } catch {}
  }

  // ---- The whole book ----
  // Which pages of this book are safely stored (null: the background didn't answer).
  async function saved(me) {
    for (let i = 0; i < 5; i++) {
      const r = await tell({ type: "havePages", id: book().key, height: me.height });
      if (r && r.pages) return new Set(r.pages);
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    return null;
  }

  async function go(me) {
    let list = me.want.filter((n) => !me.have.has(n));
    for (let round = 1; round <= ROUNDS && list.length && !me.stop; round++) {
      if (round > 1) await wait(me, 15000, `Trying ${list.length} page${list.length > 1 ? "s" : ""} again that would not load…`);
      const aside = [];
      let row = 0, troubles = 0;
      for (let i = 0; i < list.length && !me.stop; i++) {
        const n = list[i];
        me.next = list.slice(i, i + 6);
        if (me.have.has(n)) continue;
        show(me);
        const r = await getPage(me, n);
        if (r === "stop") return;
        if (r === "ok") { row = 0; troubles = 0; me.have.add(n); me.times.push(Date.now()); if (me.times.length > 30) me.times.shift(); }
        else {
          aside.push(n); row++;
          // The first ten pages all say "no access": it's the whole book, so don't ask for the rest.
          if (me.denied.size >= 10 && !me.have.size) { for (const x of me.want) me.denied.add(x); break; }
          if (row >= 5 && !me.denied.has(n)) {
            // Five pages in a row: it's the site or the connection, not these pages. Wait, then go back to them.
            if (troubles >= 14) { end(me, `Pages stopped loading (${me.why.get(n)}). ${me.have.size} pages are kept; start again later to go on.`, "stop"); await tell({ type: "pagesStopped", why: `pages stopped loading (${me.why.get(n)})` }); return; }
            const s = TROUBLE_WAITS[Math.min(troubles++, TROUBLE_WAITS.length - 1)];
            await wait(me, s * 1000, `Pages stopped loading (${me.why.get(n)}). Waiting ${Math.round(s / 60)} min, then trying again from page ${aside[aside.length - 5]}.`);
            aside.splice(-5); i -= 5; row = 0;
            continue;
          }
        }
        show(me); beat(me);
        await wait(me, Math.max(100, gapMs(me) - (Date.now() - me.askedAt)));   // counted from the last time the site was asked
      }
      if (me.stop) return;
      // Ask the background what is really stored; anything lost on the way is fetched again.
      me.have = (await saved(me)) || me.have;
      list = me.want.filter((n) => !me.have.has(n) && !me.denied.has(n));
    }
    if (me.stop) return;
    const missing = me.want.filter((n) => !me.have.has(n));
    const first = missing[0], why = missing.length ? (me.denied.has(first) ? "the site doesn't give access to it" : me.why.get(first) || "") : "";
    const r = await tell({ type: me.kind === "repair" ? "pagesEnd" : "autoFinish", pages: true, title: document.title, name: me.name,
      finish: me.finish, expected: book().total, missing, why });
    const n = book().total;
    if (missing.length) end(me, `⚠ ${me.have.size} of ${me.kind === "repair" ? me.want.length : n} pages. Would not load: ${missing.slice(0, 12).join(", ")}${missing.length > 12 ? ", …" : ""}${why ? " (" + why + ")" : ""}. ` +
      (me.kind === "manual" ? "Start again to try only these pages." : "They're tried again later."), "stop");
    else end(me, me.kind === "repair" ? `✓ All ${me.want.length} missing pages are here.` : r && r.saving ? `✓ All ${n} pages are here – saving the ZIP…` : `✓ All ${n} pages are here. Click the extension's icon, then Download ZIP.`, "done");
  }

  async function start(opts) {
    const b = book();
    if (!b) return { ok: false };
    if (run && !run.over) {
      if (run.kind === opts.kind) return { ok: true, pages: true, already: true };
      stop();
    }
    const me = (run = { kind: opts.kind || "manual", speed: opts.speed || "normal", name: opts.name || "", finish: !!opts.finish,
      want: [], have: new Set(), denied: new Set(), why: new Map(), times: [], recent: new Map(), handsOff: 0, began: Date.now(),
      rateGap: RATE_GAP, siteGap: RATE_GAP, page: 0, stop: false, over: false });
    me.stopped = new Promise((ok) => { me.stopNow = ok; });
    me.want = opts.only && opts.only.length ? opts.only.filter((n) => n >= 1 && n <= b.total) : Array.from({ length: b.total }, (_, i) => i + 1);
    me.height = height();
    panel(me);
    const st = await chrome.storage.local.get({ dynamicCfg: null, along: true }).catch(() => ({}));
    me.dyn = st.dynamicCfg;
    me.have = (await saved(me)) || new Set();
    setAlong(me, st.along !== false);
    // Tells Chrome this tab is doing something, so it isn't frozen while it's behind other tabs.
    try { navigator.locks.request("image-collector-" + Math.random(), () => me.stopped); } catch {}
    go(me).catch((e) => end(me, "Something went wrong: " + e.message + ". Start again – it goes on from here.", "stop"))
      .finally(() => { if (!me.over && me.stop) end(me, `Stopped. ${me.have.size} pages are kept; start again to go on.`, "stop"); });
    return { ok: true, pages: true, total: b.total, have: me.want.filter((n) => me.have.has(n)).length };
  }

  function stop() { if (run && !run.over) { run.stop = true; run.stopNow(); } }
  // You pressed Stop: a crawl or repair this belongs to stops too.
  function stopByYou() { if (run && !run.over) { const k = run.kind; stop(); if (k !== "manual") tell({ type: "stoppedByYou" }); } }

  // The run is over: say how it went. The message stays until you click it away (except when all went well).
  function end(me, text, kind) {
    if (me.over) return;
    me.over = true; me.stop = true; me.stopNow();
    toHook({ do: "off", quiet: kind === "check" || hush(me) });
    show(me, text, kind);
    if (me.ui) { me.ui.along.parentElement.hidden = true; me.ui.btn.textContent = "OK"; me.ui.btn.onclick = () => me.ui.host.remove(); }
  }

  // ---- The little panel in the corner ----
  function panel(me) {
    document.getElementById("image-collector-panel")?.remove();
    const host = document.createElement("div");
    host.id = "image-collector-panel";
    Object.assign(host.style, { position: "fixed", right: "16px", bottom: "76px", zIndex: 2147483647 });   // above the reader's own buttons
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>
      .box { display: flex; gap: 10px; align-items: center; width: 340px; box-sizing: border-box; padding: 10px 12px; border-radius: 10px;
        background: #1d4ed8; color: #fff; font: 13px/1.4 system-ui, sans-serif; box-shadow: 0 4px 18px rgba(0,0,0,.35); }
      .box.wait { background: #92400e; } .box.stop, .box.check { background: #b91c1c; } .box.done { background: #15803d; }
      img { width: 42px; height: 56px; object-fit: cover; border-radius: 3px; background: #fff; flex: none; }
      .txt { flex: 1; min-width: 0; } b { display: block; font-size: 14px; }
      .bar { height: 5px; border-radius: 3px; background: rgba(255,255,255,.3); margin: 6px 0; overflow: hidden; }
      .bar i { display: block; height: 100%; width: 0; background: #fff; }
      label { display: flex; gap: 6px; align-items: center; margin-top: 6px; font-size: 12px; cursor: pointer; } label[hidden] { display: none; }
      input { margin: 0; accent-color: #fff; cursor: pointer; }
      button { flex: none; font: 600 12px system-ui, sans-serif; color: inherit; background: rgba(255,255,255,.2); border: 0; border-radius: 6px; padding: 6px 10px; cursor: pointer; }
      button:hover { background: rgba(255,255,255,.35); }
    </style><div class="box" role="status"><img alt="" hidden><div class="txt"><b></b><div class="bar"><i></i></div><span></span><label title="Shows each page as soon as it's saved. When you scroll yourself, it waits half a minute."><input type="checkbox"><div>Scroll the book along<i></i></div></label></div><button>Stop</button></div>`;
    const $ = (s) => root.querySelector(s);
    me.ui = { host, box: $(".box"), img: $("img"), t1: $("b"), bar: $(".bar i"), t2: $("span"), btn: $("button"), along: $("input"), waits: $("label i") };
    me.ui.btn.onclick = stopByYou;
    me.ui.along.onchange = () => { try { chrome.storage.local.set({ along: me.ui.along.checked }); } catch {} };
    if (me.kind === "repair") me.ui.along.parentElement.hidden = true;
    (document.body || document.documentElement).appendChild(host);
    show(me, "Starting…");
  }
  function left(me) {                                // "about 2 h 10 min left"
    const t = me.times;
    const each = Math.max((me.steady || 2) * 1000, t.length >= 5 ? (t[t.length - 1] - t[0]) / (t.length - 1) : Math.max(PAGE_PX / (SPEEDS[me.speed] || 200), me.siteGap) * 1000);
    const min = Math.ceil(each * me.want.filter((n) => !me.have.has(n)).length / 60000);
    return min >= 90 ? `about ${Math.floor(min / 60)} h ${min % 60} min left` : `about ${min} min left`;
  }
  const doneOf = (me) => me.want.reduce((a, n) => a + (me.have.has(n) ? 1 : 0), 0);
  function show(me, note, kind) {
    if (!me.ui) return;
    const d = doneOf(me), all = me.want.length;
    me.ui.box.className = "box " + (kind || "");
    me.ui.t1.textContent = me.kind === "repair" ? `${d} of ${all} missing pages saved` : `${d} of ${all} pages saved`;
    me.ui.bar.style.width = (all ? (d / all) * 100 : 0) + "%";
    me.ui.t2.textContent = note || `${left(me)}. You can use other tabs meanwhile.`;
  }
  function picture(me, blob) {
    if (!me.ui || document.hidden) return;
    if (me.pic) URL.revokeObjectURL(me.pic);
    me.pic = URL.createObjectURL(blob);
    me.ui.img.src = me.pic; me.ui.img.hidden = false;
  }
  // Tells the background how far it is (shown on the Batch page).
  function beat(me, note, until) {
    if (me.kind === "manual" && !note && Date.now() - (me.beatAt || 0) < 5000) return;
    me.beatAt = Date.now();
    tell({ type: "progress", done: doneOf(me), total: me.want.length, page: me.page, note: note || "", until: until || 0, left: left(me) });
  }

  return {
    book, start, stop, stopByYou,
    has: (n) => !!run && !run.over && (run.recent.has(n) || run.have.has(n)),   // saved by the run in this tab
    got: (n, h) => { if (run && !run.over && h >= run.height * 0.8) run.have.add(n); },   // the reader loaded this page itself (you scrolled there) and it's stored: no need to ask for it again
    state: () => (run && !run.over ? { running: true, pages: true, speed: run.speed, done: doneOf(run), total: run.want.length } : null)
  };
})();
