# Image Collector (Chrome extension)

Turn it on, browse, and it collects every image you see. Click **Download ZIP** to get them all in one ZIP, named `1.jpg`, `2.png`, `3.webp`, ...

## Install (about 1 minute)
1. Download this repository (green **Code** button → **Download ZIP**, or `git clone`) and unzip it somewhere you'll keep it.
2. In Chrome, open `chrome://extensions`.
3. Turn on **Developer mode** (top-right switch).
4. Click **Load unpacked** and pick the unzipped folder (the one containing `manifest.json`).
5. Pin it: click the puzzle icon in the toolbar, then the pin next to "Image Collector".

**Updating:** replace the files in that folder with the new ones, then press the round arrow (reload) on the extension's card at `chrome://extensions`. Reload book tabs that were open (F5). A crawl that was running opens its book again and goes on from the page where it was.

## Use
- Click the icon and flip the switch to **ON** (the icon turns blue). The badge shows how many images are collected.
- Browse normally. Scroll down pages so lazy-loaded images load; they get picked up too. It works across all tabs.
- **HathiTrust books:** open the book and click **⬇ Save all N pages** in the popup (more about it below). You can also just scroll through the pages you want with the collector ON; each page is saved as it loads. (Reload the page once after installing or updating the extension.)
- **Auto-scroll** (other sites): pick a speed (Very slow, Slow, Slow–Normal, Normal, Normal–Fast, Fast, or **Dynamic**, which keeps changing the pace between slow and normal with short stops) and click **⬇ Auto-scroll**. The page scrolls down by itself (it also finds a reader's own scroll area) so every image loads and is saved. Keep the tab in front: while it's behind another tab, pages don't load, so scrolling pauses. It first jumps back to the very first page (readers like HathiTrust often open at the first text page, not the cover), then scrolls down. It stops by itself at the end; click the blue badge or press **Esc** to stop earlier. Use **Slow** on sites that limit how fast you can load pages.
- **Download & close automatically**: tick "When it reaches the end: download the ZIP after 5 s, then close the page" before starting auto-scroll. When the page can't scroll any further for 5 seconds, the ZIP is saved to your Downloads folder by itself (named after the page title), the page is closed, and the list is cleared ready for the next book. If the download fails, nothing is closed or cleared.
- **ZIP file name**: type a name in the popup (Persian/Arabic letters are fine), e.g. `my-book`, and the ZIP is saved as `my-book.zip`. It works for **Download ZIP** and for the automatic download at the end of auto-scroll. Leave it empty and the ZIP is named after the book/page title automatically (e.g. `Moody's manual of investments ... yr.1914.zip`, with the "Full View | HathiTrust" part removed). Only if no name is known does Chrome ask you where to save and what to call it. The name is emptied when you Clear, ready for the next book.
- Click **Download ZIP**. A tab opens, fetches each image, and saves `images_<date>_<time>.zip` to your Downloads.
- **Clear** empties the list to start a new batch. Turning it **OFF** stops collecting but keeps the list.
- **Only from this website**: open the site you want, then tick this box in the popup. It only collects from that site (and its subdomains) and ignores your other tabs. Untick it to collect from everywhere again.
- Optional: tick "Skip tiny images" to drop icons and 1x1 tracking pixels.

## HathiTrust books: saved page by page
HathiTrust's own reader loads pages only while its tab is in front of you, and a page that failed once can't load again until the book is reopened. So the extension doesn't scroll that reader. It asks for one page picture at a time (the same picture, from the same address, that the reader shows), waits until that page is stored, and only then goes on to the next one. A small panel in the book's tab shows how far it is.

- **Works behind other tabs.** Keep the book's tab open; what's in front doesn't matter.
- **Goes on where it was.** After Stop, a closed tab, a restarted browser or an update, only the pages that aren't here yet are asked for.
- **Stays inside the site's limit.** HathiTrust says in its answers how many pages may be asked for (50 a minute) and how much of that is used up. The extension never goes faster, slows down when half is used up, and when the site says "too many requests" it asks for nothing until the time the site gives.
- **Stops for the "are you human" check.** Only you can pass it. The icon shows a red **!** on every tab; open the crawl tab and pass the check, and saving goes on by itself.
- **Problem pages:** a page that doesn't load is tried 3 times, then put aside and tried again after the rest of the book (3 rounds). A page that arrives damaged is asked for again.
- **Books that can't go on:** a book you may only search in (no full view) is skipped. When the site keeps refusing one book's pages for about an hour, its pages are kept and the next book is taken; when that one is refused too, the crawl pauses instead of running through the whole list.
- **Another page in the crawl tab:** if you click a link there (or the site opens a login page), nothing of it is taken for the book. After two minutes the book opens there again and goes on.
- **Speeds** (Very slow … Fast, Dynamic) set the pause between pages: about 13 s, 6 s, 4 s, 2.6 s or 2 s a page. No speed can promise that the site doesn't notice or limit automated use.

**Please read HathiTrust's rules first:** its [Acceptable Use Policy](https://hathitrust.org/acceptable-use) doesn't allow automated downloading or downloading in bulk, and says access can be slowed down, blocked or ended. If your university or library is a [HathiTrust member](https://www.hathitrust.org/member-libraries/member-list/), log in through it: the site's own **Download** box then offers the whole public-domain book as one file. For many books, ask HathiTrust for permission.

## Batch crawl (download a whole list of books)
Click **📚 Batch crawl a list of books** in the popup.
1. Pick the books: the built-in **Moody's list** (246 public-domain volumes on HathiTrust) is shown with a checkbox next to each book – tick exactly the ones you want (filter by priority, search by name/year/id, "Select all shown", "Clear selection"; your ticks are remembered). Or paste your own list, one per line as `name<Tab>link` or just a link.
2. Pick the speed (the page shows about how long 1,000 pages take; with **Dynamic** you set the speed range, how long each speed lasts, and how often/how long it stops), how long to wait after each book opens, and the pause between books. **HathiTrust books → Scroll the reader** brings back the way of older versions; it only works while the crawl tab is in front.
3. Click **▶ Start**. A new crawl tab opens and, for each book, it: opens the book → saves all its pages one after the other → checks that none is missing → saves the ZIP named after the book (e.g. `Moody's Manual of Investments - 1919 - v. 10, pt. 2 - nyp.33433057650164.zip`) → goes to the next one. The list shows how many pages are saved and how long it takes.

While a crawl is running, only images from the crawl tab's book are collected – your other tabs are ignored. Keep the crawl tab open; you can use other tabs meanwhile. **⏸ Pause** and **▶ Start** continue where it stopped, from the same page; **■ Stop** ends the run. **One collection per tab:** every tab collects its own images. The badge, the count in the popup, Download ZIP and Clear are all for the tab you're looking at, so images from other tabs never get mixed in. When a tab opens a different book (another `?id=` in the link) its collection starts empty; closing a tab drops its collection (except the unfinished book of a crawl or repair, which is kept so it can go on). The crawl and Repair use only their own tab.

**Pages from another book:** the folder check reads `_sources.txt` in each ZIP and compares the book id each page came from. Pages from another book are shown ("1 page from another book (5)") and count as missing, so Repair replaces them. Pages with no line in `_sources.txt` (e.g. pages added by Repair before version 2.8) are shown as "can't be verified".

**🔍 Deep search:** before downloading, press *Deep search: count pages*. It opens each ticked book (or your own list) one at a time in a tab, reads how many pages it has, and shows it next to the name (e.g. "842 pages"). Nothing is downloaded and no images are collected from that tab. It pauses between books using the "Pause between books" setting, and if the site shows a "checking your browser" or rate-limit page it stops and waits until the page is back. Books already counted are skipped.

**📁 Check a folder:** press *Check a folder…* and choose where your ZIPs are (subfolders two levels deep are included). Books that already have a ZIP there get a "📁 in folder" mark, "×2" if there is more than one copy (names ending in "(2)", " (1)" or "- Copy" count as the same book). A file is matched by the HathiTrust id in its name, by the exact book name, or by a shortened name that fits only one book. Files with random names can't be matched; they're counted and listed when you hover over the result line. With "Skip books already downloaded" on, these books are skipped by the crawl. It also reads the list of files inside each ZIP (not the images themselves, so it's quick) and finds the highest page number (e.g. caption842.jpg) and any gaps. Compared with the book's page count (from Deep search or an earlier crawl) the mark shows "✓ complete 842/842", "⚠ 500/842 pages – 342 missing", or, if the page count isn't known yet, "last page 842 – page count needed". Each copy is checked on its own. Use ↻ Check again after more downloads. Click a 📁 mark to choose a copy and **📂 Open location** (shows it in its folder) or **📄 Open file**. This works for ZIPs that Chrome downloaded itself and that are still in its download list (chrome://downloads); for other files it copies the name and tells you which folder it's in.

**⏳ Waits for each page (when scrolling):** while auto-scrolling a book (pages labelled captionN), it doesn't scroll past a page on screen that hasn't loaded and been collected yet: it waits for it (badge "Waiting for page N to load…"), then goes on. This works with every speed, Dynamic included. If a page still hasn't loaded after 20 s, it's noted and skipped for now (the crawl goes back for it before saving). If 5 pages in a row don't load, the site is probably limiting: it stops and waits (red badge) and goes on by itself when pages load again. A crawl then opens the book again after a pause (longer each time), and after about an hour without new pages leaves it and takes the next book. Waiting is never taken for the end of the book.

**↩ Skipped pages (when scrolling):** if a few pages were skipped while scrolling, the crawl goes back for them before saving: it opens the book at each missing page (…&seq=N), waits for it to load, then saves the complete ZIP. If most of the book is missing, or 6 pages in a row won't load, it doesn't try (the site is probably refusing) and the page check below applies.

**Incomplete ZIPs are completed, not downloaded again:** a book that already has a ZIP in the checked folder is never crawled from the start. **🛠 Repair all incomplete** completes every incomplete ZIP (with a known page count) one after another, fetching only the missing pages. Pressing **▶ Start** does the same for the chosen books first, then downloads the books that have no ZIP yet. When a repaired file checks complete, the old incomplete one is removed; pages that still can't be loaded are reported and the old file is kept.

**🛠 Repair:** in the 📁 menu, an incomplete ZIP has a Repair button. It opens the book once and asks only for the missing pages, one by one (other readers: opens the book at each missing page), then writes "<name> (repaired).zip" next to the old file (the old file is kept): the old pages are copied over as they are, the new ones are added, and the new file is checked the same way. It waits while the site shows a check page, and tells you which pages still couldn't be loaded. The first time, Chrome asks to allow saving into the folder.

**Files with random names** (e.g. `21c686ac-….zip`): the folder check looks inside them. Every ZIP made by this extension has `_sources.txt` with the page links, which contain the book's HathiTrust id, so the book is found for sure and the file is counted for that book; a button renames it to the book's name. If a ZIP has no id inside, it lists books with the same page count as a hint, can show the first pages so you can read the title, and lets you pick the book and rename the file. Renaming never overwrites: if the name is taken it adds "(2)". Files that aren't matched to a book are never deleted by Keep the best copy.

**🧹 Keep the best copy:** when books have several ZIPs (×2, ×3) or an incomplete one, this button shows a list first: for each book which copy is kept (the one with the most real pages; a complete or repaired copy wins) and which are deleted. Nothing is deleted until you press the button under the list. Deleted files are removed for good (not to the Recycle Bin). If the kept copy is incomplete, it's then repaired, one book after another (keep the page open); when the repaired file is complete, the old copy is deleted too. If a repair can't load any page, the remaining repairs stop.

Page counts only count real page numbers (1 … the book's page count); numbers above it are shown separately as "extra".

**Page check:** before saving, it compares the pages it got with the book's real page count (HathiTrust's page total). If pages are missing – e.g. 500 of 842 because the site stopped sending them – the ZIP is **not** saved and the book is marked "⚠ incomplete" with the missing page numbers and the reason. The pages that did load are kept, the next book goes on, and the missing pages get one more try at the end of the list (and again whenever you press **▶ Start**). If a page can't be had at all, **💾 Save the N pages anyway** makes a ZIP whose name says it's incomplete. The pages of at most 4 unfinished books are kept. (When scrolling, the batch stops at an incomplete book instead and waits for Start.) If a site has no page count, the book is saved and marked "total not known". Click a book's name in the list to open it on the site and copy its name to the clipboard. Finished books are remembered (click ✕ on a book's "✓ downloaded" mark to download it again), so with "Skip books already downloaded" a new run only does the rest. There is no time limit per book, so very long books are fine. Only if a book's page never opens (about 2 minutes of retries) is it marked failed and the crawl moves on.

## What it catches
`<img>` tags (including `srcset` and lazy `data-src`), `<picture>` sources, CSS background images, video posters, SVG images, embedded `data:` images, `blob:` images that a page builds itself (for example book-reader pages like HathiTrust: they're saved the moment they appear, before the page throws them away), and any image the browser downloads while it's on. The same image URL is only saved once.

## Inside the ZIP
- A HathiTrust book: only its pages, `caption1.jpg`, `caption2.png`, … in order, without the website's logos and icons.
- `1.jpg`, `2.png`, ... in the order they were seen. The extension is detected from the actual file.
- Images that have an `aria-labelledby` label are named after it instead, e.g. `<img aria-labelledby="caption492" ...>` becomes `caption492.jpg`.
- `_sources.txt` lists which original URL and page each number came from.
- `_failed.txt` (only if needed) lists images that couldn't be downloaded, e.g. expired links.

Everything runs locally; no data is sent anywhere.
