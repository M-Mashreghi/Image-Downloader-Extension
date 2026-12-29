// When the extension's files are replaced without pressing "reload" on chrome://extensions,
// Chrome can keep running the old background script. The popup and the Batch page notice
// that and reload the extension once.
(async () => {
  const want = chrome.runtime.getManifest().version;
  const r = await chrome.runtime.sendMessage({ type: "version" }).catch(() => null);
  if (r && r.version === want) return;
  const { reloadedFor } = await chrome.storage.local.get({ reloadedFor: "" });
  if (reloadedFor === want) return;
  await chrome.storage.local.set({ reloadedFor: want, reopenPage: /batch\.html$/.test(location.pathname) ? "batch.html" : "" });
  chrome.runtime.reload();
})();
