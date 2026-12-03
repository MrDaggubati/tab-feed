const DEFAULTS = TABFEED_DEFAULTS;
const SYNC_DEBOUNCE_MS = 500;
const SYNC_MAX_DELAY_MS = 2000;
let timer = null, deadline = null, syncing = null, resync = false;

function categorize(tab) {
  let host = '';
  try { host = new URL(tab.url).hostname.toLowerCase(); } catch (_) {}
  const text = ((tab.title || '') + ' ' + tab.url).toLowerCase();
  for (const cat of CATEGORIES) {
    if (cat.privateIp && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return cat.name;
    if (cat.hosts.some(h => host === h || host.endsWith('.' + h))) return cat.name;
  }
  for (const cat of CATEGORIES) {
    if (cat.words.some(w => text.includes(w))) return cat.name;
  }
  return FALLBACK_CATEGORY;
}

function skip(tab, cfg) {
  return tab.incognito || !parseWebUrl(tab.url) || tab.url.length > 16384 || isTabFeedUrl(tab.url, cfg);
}

async function nativeGroup(tab) {
  if (!(tab.groupId >= 0) || !browser.tabGroups?.get) return '';
  try { return (await browser.tabGroups.get(tab.groupId)).title || ''; } catch (_) { return ''; }
}

async function collect(cfg) {
  const tabs = (await browser.tabs.query({})).filter(tab => !skip(tab, cfg));
  const titles = new Map();
  const out = [];
  for (const t of tabs) {
    let group = '';
    if (t.groupId != null && t.groupId !== -1) {
      if (!titles.has(t.groupId)) {
        let name = await nativeGroup(t);
        titles.set(t.groupId, name);
      }
      group = titles.get(t.groupId);
    }
    out.push({title: (t.title || t.url).slice(0, 4096), url: t.url, group, category: categorize(t)});
  }
  return out;
}

async function syncOnce() {
  if (typeof localEnabled === "function" && await localEnabled()) { return; }
  try {
    const cfg = await browser.storage.local.get(DEFAULTS);
    const server = parseWebUrl(cfg.serverUrl);
    if (!server) throw new Error('Invalid server URL');
    const injection = injectOpenQueues(cfg);
    const tabs = await collect(cfg);
    // Do not push an empty snapshot to older, destructive server versions.
    if (tabs.length) {
      const endpoint = new URL('/push', server.origin);
      endpoint.searchParams.set('token', cfg.token || '');
      const publish = body => requestJson(endpoint.href, {method: 'POST', headers: {'Content-Type': 'text/plain'}, body});
      const body = JSON.stringify({tabs});
      // A single snapshot remains compatible with older server implementations.
      // Only split an oversized snapshot after the server confirms merge semantics.
      if (new TextEncoder().encode(body).length <= 9_000_000) {
        await publish(body);
      } else {
        const revisionUrl = new URL('/revision', server.origin);
        revisionUrl.searchParams.set('token', cfg.token || '');
        const capability = await requestJson(revisionUrl.href, {method: 'GET'});
        if (capability?.merge !== true) throw new Error('Update the server before syncing a large snapshot');
        // Each entry is bounded; 40 entries with bounded images stay under the server limit.
        for (let offset = 0; offset < tabs.length; offset += 40) {
          await publish(JSON.stringify({tabs: tabs.slice(offset, offset + 40)}));
        }
      }
    }
    await injection;
    await browser.storage.local.set({lastSync: {ok: true, count: tabs.length, at: Date.now()}});
  } catch (error) {
    // Avoid logging full request URLs: they may contain the deployment token.
    await browser.storage.local.set({lastSync: {ok: false, error: 'Server sync failed. Check URL, token and connectivity.', at: Date.now()}});
  }
}
function clearScheduled() {
  clearTimeout(timer); clearTimeout(deadline);
  timer = deadline = null;
}
function sync() {
  clearScheduled();
  if (syncing) { resync = true; return syncing; }
  syncing = (async () => {
    do { resync = false; await syncOnce(); } while (resync);
  })().finally(() => { syncing = null; });
  return syncing;
}
function flushScheduled() {
  clearScheduled();
  void sync().catch(() => { /* next event or alarm retries */ });
}
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(flushScheduled, SYNC_DEBOUNCE_MS);
  if (deadline === null) deadline = setTimeout(flushScheduled, SYNC_MAX_DELAY_MS);
}

browser.tabs.onCreated.addListener(schedule);
browser.tabs.onAttached.addListener(schedule);
browser.tabs.onRemoved.addListener((id, info) => {
  if (!info?.isWindowClosing) schedule();
});
browser.tabs.onUpdated.addListener((id, change) => {
  if ('url' in change || 'title' in change || 'groupId' in change || 'favIconUrl' in change || change.status === 'complete') schedule();
  if (change.status === 'complete') Promise.resolve(typeof localEnabled === 'function' ? localEnabled() : false).then(local => {if (!local) return injectQueue(id);}).catch(() => {});
});
if (browser.tabGroups) {
  if (browser.tabGroups.onUpdated) browser.tabGroups.onUpdated.addListener(schedule);
  if (browser.tabGroups.onRemoved) browser.tabGroups.onRemoved.addListener(schedule);
}
if (browser.storage.onChanged) browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && ('serverUrl' in changes || 'token' in changes)) {
    schedule();
  }
});
if (browser.permissions.onRemoved) browser.permissions.onRemoved.addListener(() => {schedule();});
if (browser.permissions.onAdded) browser.permissions.onAdded.addListener(() => {schedule();});
browser.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === 'tabfeed-open-queue' && sender.id === browser.runtime.id && sender.url === browser.runtime.getURL('popup.html')) return enqueueOpenQueue(msg.mode);
  if (msg === 'sync-now') return sync();
  if (msg?.type === 'tabfeed-queue-ready') {
    return browser.storage.local.get(DEFAULTS).then(cfg => authorizedQueueSender(sender, cfg, true))
      .then(tab => ({ok: Boolean(tab)})).catch(() => ({ok: false}));
  }
  if (msg?.type === 'tabfeed-revisit') return enqueueNavigation(msg, sender);
  if (msg?.type === 'tabfeed-workspace') return enqueueWorkspace(msg, sender);
  if (msg?.type === 'tabfeed-burn') return enqueueBurn(msg, sender);
});
browser.runtime.onStartup.addListener(schedule);
// Revoke legacy broad website grants; retain only the configured server grant.
async function revokeLegacyWebsiteAccess() {
  const cfg = await browser.storage.local.get(DEFAULTS);
  const server = parseWebUrl(cfg.serverUrl);
  const keep = server ? hostPermission(server) : null;
  const grants = await browser.permissions.getAll();
  const origins = (grants.origins || []).filter(origin => origin !== keep);
  if (origins.length) await browser.permissions.remove({origins});
  if (grants.data_collection?.includes('websiteContent')) {
    try { await browser.permissions.remove({data_collection:['websiteContent']}); } catch (_) {}
  }
  await browser.storage.local.remove(['metadataEnabled','previewImagesEnabled']);
}
browser.runtime.onInstalled.addListener(() => { revokeLegacyWebsiteAccess().catch(() => {}).finally(schedule); });
browser.alarms.create('resync', {periodInMinutes: 5});
browser.alarms.onAlarm.addListener(a => { if (a.name === 'resync') void sync().catch(() => {}); });
