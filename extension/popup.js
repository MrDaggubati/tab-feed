const DEFAULTS = TABFEED_DEFAULTS;
const $ = id => document.getElementById(id);

function show(last) {
  if (!last) { $("status").textContent = "Not synced yet."; return; }
  const t = new Date(last.at).toLocaleTimeString();
  $("status").textContent = last.ok
    ? `Last sync ${t}: ${last.count} tabs published.`
    : `Last sync ${t} failed: ${last.error}`;
}

(async () => {
  const cfg = await browser.storage.local.get({ ...DEFAULTS, lastSync: null });
  $("serverUrl").value = cfg.serverUrl;
  $("token").value = cfg.token;
  show(cfg.lastSync);
})();

$("save").addEventListener("click", async () => {
  await browser.storage.local.set({ serverUrl: $("serverUrl").value.trim(), token: $("token").value });
  $("status").textContent = "Syncing…";
  await browser.runtime.sendMessage("sync-now");
  show((await browser.storage.local.get("lastSync")).lastSync);
});
