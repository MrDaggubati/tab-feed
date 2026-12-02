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
  await browser.storage.local.set({deployment:"server", serverUrl, token: $('token').value});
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

$('open-local').onclick=async()=>{try{const result=await browser.runtime.sendMessage({type:'tabfeed-open-queue',mode:'local'});if(!result?.ok)throw Error('Unable to open workspace');}catch(e){$('deployment-status').textContent=e.message;}};
$('save-local').onclick=async()=>{try{const [tab]=await browser.tabs.query({active:true,currentWindow:true});await browser.runtime.sendMessage({localAction:'saveTab',id:tab.id});$('deployment-status').textContent='Saved locally';}catch(e){$('deployment-status').textContent=e.message;}};
$('use-local').onclick=async()=>{await browser.storage.local.set({deployment:'local'});$('deployment-status').textContent='Standalone mode active';};
browser.storage.local.get({deployment:TABFEED_DEFAULTS.token?'server':'local'}).then(v=>$('deployment-status').textContent='Mode: '+v.deployment);

browser.storage.local.get({previewImagesEnabled:false}).then(v=>$('preview-images').checked=v.previewImagesEnabled);
$('preview-images').onchange=()=>browser.storage.local.set({previewImagesEnabled:$('preview-images').checked});

// Use the existing local policy API; do not introduce a second collection state.
let collectionBusy = false;
async function showCollection() {
  const {deployment} = await browser.storage.local.get({deployment:TABFEED_DEFAULTS.token?'server':'local'});
  $('collection-controls').hidden = deployment !== 'local';
  if (deployment !== 'local') return;
  const {cfg} = await browser.runtime.sendMessage({localAction:'list'});
  $('collect').checked = cfg.mode !== 'paused';
  $('transient').checked = cfg.mode === 'transient' && !!cfg.closeVisited;
  $('collect').disabled = collectionBusy;
  $('transient').disabled = collectionBusy || cfg.mode === 'paused';
  $('collection-status').textContent = cfg.mode === 'paused' ? 'Collection paused.' :
    cfg.mode === 'transient' && cfg.closeVisited ? 'Collection and transient closure enabled.' :
    'Collection enabled; automatic closure disabled.';
}
async function changeCollection() {
  if (collectionBusy) return;
  collectionBusy = true;
  const collect = $('collect').checked, transient = $('transient').checked;
  $('collect').disabled = $('transient').disabled = true;
  try {
    const {cfg} = await browser.runtime.sendMessage({localAction:'list'});
    const closeVisited = collect && transient && (cfg.closeVisited || confirm('Allow automatic closure of visited transient tabs? Unsaved work may be lost.'));
    const policy = {...cfg, mode:!collect?'paused':closeVisited?'transient':'passive', transientPreferred:!!closeVisited, closeVisited:!!closeVisited};
    const result = await browser.runtime.sendMessage({localAction:'policy',policy});
    if (!result?.ok) throw Error('Policy update not confirmed');
  } catch (_) {
    collectionBusy = false;
    await showCollection().catch(()=>{});
    $('collection-status').textContent = 'Unable to update collection settings.';
    return;
  }
  collectionBusy = false;
  await showCollection();
}
$('collect').onchange = $('transient').onchange = changeCollection;
const refreshCollection = () => showCollection().catch(()=>{$('collection-status').textContent='Unable to read collection settings.';});
browser.storage.onChanged.addListener((changes,area)=>{if(area==='local' && (changes.localPolicy || changes.deployment) && !collectionBusy) void refreshCollection();});
void refreshCollection();
