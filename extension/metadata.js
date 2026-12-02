// Optional enrichment. No server-side scraping, page bodies, or cross-origin icon fetches.
const METADATA_ORIGINS = ['http://*/*', 'https://*/*'];
const MAX_ICON_BYTES = 16384;
const ICON_TYPE = /^image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon)$/;
const metadataCache = new Map(), metadataPending = new Map();
const metadataQueue = [];
let metadataWorkers = 0;

async function metadataAllowed(cfg) {
  if (!cfg.metadataEnabled) return false;
  try {
    const permissions = await browser.permissions.getAll();
    if (Array.isArray(permissions.data_collection) && !permissions.data_collection.includes('websiteContent')) return false;
    return await browser.permissions.contains({origins: METADATA_ORIGINS});
  } catch (_) { return false; }
}

function embeddedIcon(value) {
  return typeof value === 'string' && value.length <= 22000 &&
    /^data:image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : '';
}

async function smallFavicon(pageUrl, iconUrl, maxBytes=MAX_ICON_BYTES) {
  const embedded = embeddedIcon(iconUrl);
  if (embedded) return embedded;
  const page = parseWebUrl(pageUrl), icon = parseWebUrl(iconUrl);
  // Avoid following arbitrary third-party or local-network favicon URLs supplied by a page.
  if (!page || !icon || page.origin !== icon.origin) return '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(icon.href, {credentials: 'omit', redirect: 'error',
      referrerPolicy: 'no-referrer', cache: 'force-cache', signal: controller.signal});
    const type = (response.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    if (!response.ok || !ICON_TYPE.test(type) || !response.body || Number(response.headers.get('Content-Length') || 0) > maxBytes) return '';
    const reader = response.body.getReader();
    const bytes = new Uint8Array(maxBytes);
    let length = 0;
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (length + value.length > maxBytes) { controller.abort(); return ''; }
      bytes.set(value, length);
      length += value.length;
    }
    return length ? 'data:' + type + ';base64,' + btoa(Array.from(bytes.subarray(0,length), b=>String.fromCharCode(b)).join('')) : '';
  } catch (_) { return ''; }
  finally { clearTimeout(timer); controller.abort(); }
}

function invalidateMetadata(id) {
  metadataCache.delete(id);
  metadataPending.delete(id);
}
function resetMetadata() {
  metadataCache.clear();
  metadataPending.clear();
  metadataQueue.length = 0;
}
function sameMetadataTab(a, b) {
  return a.url === b.url && (a.favIconUrl || '') === (b.favIconUrl || '');
}
function metadataFor(tab) {
  if (tab.status !== 'complete') return {};
  const cached = metadataCache.get(tab.id);
  if (cached && sameMetadataTab(cached, tab)) return cached.data;
  const pending = metadataPending.get(tab.id);
  if (!pending || !sameMetadataTab(pending, tab)) {
    const job = {id: tab.id, url: tab.url, favIconUrl: tab.favIconUrl || ''};
    metadataPending.set(tab.id, job);
    metadataQueue.push(job);
  }
  return {};
}
async function readTabMetadata(job, queued=false) {
  const cfg = await browser.storage.local.get({...TABFEED_DEFAULTS, metadataEnabled: false, deployment: "local", previewImagesEnabled: false});
  const tab = await browser.tabs.get(job.id);
  if ((queued && metadataPending.get(job.id) !== job) || tab.incognito || tab.status !== 'complete' ||
      !sameMetadataTab(job, tab) || isTabFeedUrl(tab.url, cfg) || !await metadataAllowed(cfg)) return;
  const page = parseWebUrl(tab.url);
  if (!page || !await browser.permissions.contains({origins: [hostPermission(page)]})) return;
  // executeScript returns data only. It does not install a persistent content script.
  const results = await Promise.allSettled([
    browser.tabs.executeScript(tab.id, {file: 'metadata-page.js', allFrames: false, runAt: 'document_idle'}),
    cfg.previewImagesEnabled || cfg.deployment === 'server' ? smallFavicon(tab.url, tab.favIconUrl || '') : Promise.resolve(embeddedIcon(tab.favIconUrl))
  ]);
  const current = await browser.tabs.get(tab.id);
  const latest = await browser.storage.local.get({...TABFEED_DEFAULTS, metadataEnabled: false, deployment: "local", previewImagesEnabled: false});
  if ((queued && metadataPending.get(job.id) !== job) || current.incognito || current.status !== 'complete' ||
      !sameMetadataTab(job, current) || isTabFeedUrl(current.url, latest) ||
      !await metadataAllowed(latest)) return;
  const metadata = results[0].status === 'fulfilled' ? results[0].value?.[0] : null;
  const data = {};
  if (parseWebUrl(metadata?.url)?.href === page.href) {
    for (const [key, limit] of Object.entries({description:1000, preview_url:2048, canonical:2048, author:300, publisher:300, content_type:120, published:80, modified:80, keywords:1000, headings:1000, language:40})) {
      const value = metadata[key];
      if (typeof value !== 'string' || !value.trim()) continue;
      if (['canonical','preview_url'].includes(key) && !parseWebUrl(value)) continue;
      data[key] = value.trim().slice(0,limit);
    }
  }
  if (results[1].status === 'fulfilled' && results[1].value) data.favicon = results[1].value;
  if (latest.previewImagesEnabled && data.preview_url) {
    const preview = await smallFavicon(tab.url,data.preview_url,65536);
    if (preview) data.preview = preview;
  }
  const finalTab=await browser.tabs.get(job.id);
  const finalCfg=await browser.storage.local.get({...TABFEED_DEFAULTS,metadataEnabled:false});
  if (!sameMetadataTab(job,finalTab)||finalTab.incognito||!await metadataAllowed(finalCfg)) return {};
  return data;
}
async function enrichTab(job) {
  const data=await readTabMetadata(job,true);
  if (!data || metadataPending.get(job.id)!==job) return;
  metadataCache.set(job.id,{...job,data});
  if(Object.keys(data).length) schedule();
}
function pumpMetadata() {
  while (metadataWorkers < 4 && metadataQueue.length) {
    const job = metadataQueue.shift();
    if (metadataPending.get(job.id) !== job) continue;
    metadataWorkers++;
    enrichTab(job).catch(() => { /* unavailable or restricted page; retain base tab */ }).finally(() => {
      if (metadataPending.get(job.id) === job) {
        metadataPending.delete(job.id);
        const cached = metadataCache.get(job.id);
        if (!cached || !sameMetadataTab(cached, job)) metadataCache.set(job.id, {...job, data: {}});
      }
      metadataWorkers--;
      pumpMetadata();
    });
  }
}
