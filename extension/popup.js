const DEFAULTS = {...TABFEED_DEFAULTS, metadataEnabled: false};
const $ = id => document.getElementById(id);
const WEB_ORIGINS = ['http://*/*', 'https://*/*'];
let builtInConsent = false;

function show(last) {
  if (!last) { $('status').textContent = 'Not synced yet.'; return; }
  const t = new Date(last.at).toLocaleTimeString();
  $('status').textContent = last.ok
    ? `Last sync ${t}: ${last.count} eligible open tabs synchronized.`
    : `Last sync ${t} failed: ${last.error}`;
}
async function showMetadata() {
  const cfg = await browser.storage.local.get(DEFAULTS);
  const perms = await browser.permissions.getAll();
  builtInConsent = Array.isArray(perms.data_collection);
  const enabled = cfg.metadataEnabled && (!builtInConsent || perms.data_collection.includes('websiteContent')) &&
    await browser.permissions.contains({origins: WEB_ORIGINS});
  $('enable-metadata').disabled = enabled;
  $('disable-metadata').disabled = !cfg.metadataEnabled;
  $('metadata-status').textContent = enabled ? 'Metadata enabled for future captures.' : 'Metadata disabled; basic tab capture is unchanged.';
}
(async () => {
  const cfg = await browser.storage.local.get({...DEFAULTS, lastSync: null});
  $('serverUrl').value = cfg.serverUrl;
  $('token').value = cfg.token;
  show(cfg.lastSync);
  await showMetadata();
})().catch(() => {$('metadata-status').textContent = 'Unable to read metadata permission state.';});

$('save').addEventListener('click', async () => {
  const serverUrl = $('serverUrl').value.trim();
  const server = parseWebUrl(serverUrl);
  if (!server || server.pathname !== '/' || server.search || server.hash) {
    $('status').textContent = 'Enter a valid HTTP(S) server origin, including its port if needed.';
    return;
  }
  let granted = false;
  try { granted = await browser.permissions.request({origins: [hostPermission(server)]}); } catch (_) {}
  await browser.storage.local.set({serverUrl, token: $('token').value});
  $('status').textContent = 'Syncing…';
  await browser.runtime.sendMessage('sync-now');
  show((await browser.storage.local.get('lastSync')).lastSync);
  if (!granted) $('status').textContent += ' Tab reuse and Burn-and-close are disabled: server site access was not granted.';
});
$('enable-metadata').addEventListener('click', async () => {
  const request = {origins: WEB_ORIGINS};
  if (builtInConsent) request.data_collection = ['websiteContent'];
  try {
    // Request directly from the user gesture, including Mozilla data consent when supported.
    const granted = await browser.permissions.request(request);
    await browser.storage.local.set({metadataEnabled: granted});
    await showMetadata();
    if (granted) await browser.runtime.sendMessage('sync-now');
    else $('metadata-status').textContent = 'Permission not granted. Basic capture remains enabled.';
  } catch (_) { $('metadata-status').textContent = 'Metadata permission unavailable. Basic capture remains enabled.'; }
});
$('disable-metadata').addEventListener('click', async () => {
  await browser.storage.local.set({metadataEnabled: false});
  try { await browser.permissions.remove({origins: WEB_ORIGINS}); } catch (_) {}
  if (builtInConsent) {
    try { await browser.permissions.remove({data_collection: ['websiteContent']}); } catch (_) {}
  }
  await showMetadata();
  $('metadata-status').textContent = 'Metadata disabled. Existing saved metadata is retained. Save server settings again if tab reuse is disabled.';
});
