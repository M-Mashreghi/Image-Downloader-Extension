// The extension's own small database (IndexedDB):
//  "blobs" – the picture bytes, by content hash;
//  "items" – the list of collected pictures, one small record each, so adding
//            page 2,500 of a book doesn't rewrite the whole list every time.
const DB = {
  _db: null,
  open() {
    if (this._db) return this._db;
    this._db = new Promise((resolve, reject) => {
      const req = indexedDB.open("image-collector", 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("blobs")) db.createObjectStore("blobs");
        if (!db.objectStoreNames.contains("items")) db.createObjectStore("items", { keyPath: "k" });
      };
      req.onsuccess = () => {
        // Never stand in the way of a newer version of the extension.
        req.result.onversionchange = () => { req.result.close(); this._db = null; };
        resolve(req.result);
      };
      req.onerror = () => { this._db = null; reject(req.error); };
    });
    return this._db;
  },
  // Runs fn with the named stores in one transaction: either all of it is saved or nothing is.
  async tx(mode, fn, names = ["blobs"]) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(names, mode);
      const r = fn(...names.map((n) => t.objectStore(n)));
      t.oncomplete = () => resolve(r && r.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error("the browser could not store it"));
    });
  },
  put(key, value) { return this.tx("readwrite", (s) => s.put(value, key)); },
  get(key) { return this.tx("readonly", (s) => s.get(key)); },
  del(key) { return this.tx("readwrite", (s) => s.delete(key)); },
  // The list of collected pictures.
  items() { return this.tx("readonly", (s) => s.getAll(), ["items"]); },
  putItem(item, hash, value) {
    return this.tx("readwrite", (items, blobs) => { if (hash) blobs.put(value, hash); items.put(item); }, ["items", "blobs"]);
  },
  putItems(list) { return this.tx("readwrite", (s) => { for (const i of list) s.put(i); }, ["items"]); },
  delItems(keys, hashes) {
    return this.tx("readwrite", (items, blobs) => { for (const k of keys) items.delete(k); for (const h of hashes || []) blobs.delete(h); }, ["items", "blobs"]);
  },
  // Remove picture bytes that nothing in the list uses any more.
  sweep() {
    return this.tx("readwrite", (items, blobs) => {
      const used = new Set();
      items.openCursor().onsuccess = (e) => {
        const c = e.target.result;
        if (c) { if (c.value.stored) used.add(c.value.stored); c.continue(); return; }
        blobs.openKeyCursor().onsuccess = (e2) => {
          const k = e2.target.result;
          if (k) { if (!used.has(k.key)) blobs.delete(k.key); k.continue(); }
        };
      };
    }, ["items", "blobs"]);
  },
  clear() { return this.tx("readwrite", (a, b) => { a.clear(); b.clear(); }, ["blobs", "items"]); }
};
