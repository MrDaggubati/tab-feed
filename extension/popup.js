const DEFAULTS = TABFEED_DEFAULTS;
const $ = id => document.getElementById(id);
function show(last) {
  if (!last) { $('status').textContent = 'Not synced yet.'; return; }
  const t = new Date(last.at).toLocaleTimeString();
  $('status').textContent = last.ok
    ? `Last sync ${t}: ${last.count} eligible open tabs synchronized.`
    : `Last sync ${t} failed: ${last.error}`;
}
(async () => {
  const cfg = await browser.storage.local.get({...DEFAULTS, lastSync: null});
  $('serverUrl').value = cfg.serverUrl;
  $('token').value = cfg.token;
  show(cfg.lastSync);
})().catch(() => {$('status').textContent = 'Unable to read settings.';});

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
$('open-local').onclick=async()=>{try{const result=await browser.runtime.sendMessage({type:'tabfeed-open-queue',mode:'local'});if(!result?.ok)throw Error('Unable to open workspace');}catch(e){$('deployment-status').textContent=e.message;}};
$('save-local').onclick=async()=>{try{const [tab]=await browser.tabs.query({active:true,currentWindow:true});await browser.runtime.sendMessage({localAction:'saveTab',id:tab.id});$('deployment-status').textContent='Saved locally';}catch(e){$('deployment-status').textContent=e.message;}};
$('use-local').onclick=async()=>{await browser.storage.local.set({deployment:'local'});$('deployment-status').textContent='Standalone mode active';};
browser.storage.local.get({deployment:TABFEED_DEFAULTS.token?'server':'local'}).then(v=>$('deployment-status').textContent='Mode: '+v.deployment);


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
