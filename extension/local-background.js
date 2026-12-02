/* Serialize all local writes; tab IDs are deliberately session-only. */
let localTail=Promise.resolve();
const transientTabs=new Map();
function localRun(fn){const run=localTail.then(async()=>{const data=await browser.storage.local.get({localPolicy:LocalCore.defaults,localQueue:{items:{}}});const cfg={...LocalCore.defaults,...data.localPolicy};const state=data.localQueue;LocalCore.prune(state,cfg,Date.now());return fn(state,cfg);});localTail=run.catch(()=>{});return run;}
const persistLocal=state=>browser.storage.local.set({localQueue:state});
async function localEnabled(){return (await browser.storage.local.get({deployment:TABFEED_DEFAULTS.token?'server':'local'})).deployment==='local';}
function localEvent(fn){return localRun(async(s,c)=>{if(await localEnabled())await fn(s,c);}).catch(e=>{console.error('Tab Feed local operation failed',e.name);});}
// Enrichment must never hold the serialized persistence queue.
const localMetadataJobs=new Map();
let localMetadataWorkers=0;
function scheduleLocalMetadata(tab,key,firstSeen){
  if(tab.id==null||tab.status!=='complete')return;
  const job={id:tab.id,url:tab.url,favIconUrl:tab.favIconUrl||'',key,firstSeen};
  localMetadataJobs.set(tab.id,job);
  pumpLocalMetadata();
}
function pumpLocalMetadata(){
  while(localMetadataWorkers<2&&localMetadataJobs.size){
    const [id,job]=localMetadataJobs.entries().next().value;localMetadataJobs.delete(id);localMetadataWorkers++;
    Promise.resolve().then(()=>readTabMetadata(job)).then(data=>{
      if(!data)return;
      return localEvent(async(s,c)=>{
        const item=s.items[job.key];
        if(c.mode==='paused'||!item||item.state==='burned'||item.url!==job.url||item.firstSeen!==job.firstSeen)return;
        if(!await metadataAllowed(await browser.storage.local.get(DEFAULTS)))return;
        const current=await browser.tabs.get(job.id).catch(()=>null);
        if(!current||current.url!==job.url||current.incognito)return;
        Object.assign(item,LocalCore.cleanMetadata(data));await persistLocal(s);
      });
    }).catch(()=>{}).finally(()=>{localMetadataWorkers--;pumpLocalMetadata();});
  }
}
async function captureRich(s,tab,c,manual=false,source=null){
  if(skip(tab,await browser.storage.local.get(DEFAULTS)))return null;
  const group=tab.id==null?undefined:await nativeGroup(tab);
  const key=LocalCore.capture(s,{...tab,group,category:categorize(tab)},c,Date.now(),manual,source);
  if(!key)return null;
  await persistLocal(s);
  if(s.items[key].url===tab.url)scheduleLocalMetadata(tab,key,s.items[key].firstSeen);
  return key;
}
function sameScope(a,b){return a.windowId===b.windowId&&a.cookieStoreId===b.cookieStoreId&&!a.incognito&&!b.incognito;}
browser.tabs.onCreated.addListener(tab=>localEvent(async(s,c)=>{
  if(c.mode==='paused')return;
  if(c.mode==='transient'&&tab.openerTabId!=null){
    const source=await browser.tabs.get(tab.openerTabId).catch(()=>null);
    if(source&&sameScope(tab,source)){
      let host;try{host=new URL(source.url).hostname;}catch(_){}
      if(host&&c.sources.some(h=>host===h||host.endsWith('.'+h)))transientTabs.set(tab.id,{sourceId:source.id,sourceUrl:source.url,host,visited:false,initial:null,unsafe:false});
    }
  }
  await captureRich(s,tab,c,false,transientTabs.get(tab.id)?.host);
}));
browser.tabs.onUpdated.addListener((id,change,tab)=>localEvent(async(s,c)=>{
  const t=transientTabs.get(id);if(t&&change.url&&t.initial&&change.url!==t.initial)t.unsafe=true;
  if(c.mode==='paused'||!['url','title','status','favIconUrl','groupId'].some(k=>k in change))return;
  if(t&&!t.initial&&tab.status==='complete')t.initial=tab.url;
  await captureRich(s,tab,c,false,t?.host);
}));
browser.tabs.onActivated.addListener(info=>localEvent(async(s,c)=>{
  const source=await browser.tabs.get(info.tabId).catch(()=>null);if(!source||c.mode==='paused')return;
  const current=transientTabs.get(source.id);if(current)current.visited=true;
  if(!current||!current.initial||current.initial===source.url)await captureRich(s,source,c,false,current?.host);
  await persistLocal(s);
  if(c.mode!=='transient')return;
  for(const [id,t] of transientTabs){
    if(t.sourceId!==source.id||t.sourceUrl!==source.url||!t.visited||t.unsafe||!t.initial)continue;
    const child=await browser.tabs.get(id).catch(()=>null);
    if(!child||!sameScope(child,source)||child.openerTabId!==source.id||child.active||child.pinned||child.groupId>=0||child.audible||child.status!=='complete'||child.url!==t.initial)continue;
    // Visited pages may contain unsaved work; closure requires explicit opt-in.
    // Explicit opt-in permits visited children, with browser-native undo as fallback.
    if(!c.closeVisited)continue;
    await captureRich(s,child,c,false,t.host);
    if(!await localEnabled())continue;
    const key=LocalCore.identity(child.url,c);if(!key||s.items[key]?.state!=='stream'||s.items[key]?.protected||(s.protectedGroups||[]).includes(LocalCore.groupOf(s.items[key])))continue;
    const latest=await browser.tabs.get(id).catch(()=>null);const active=await browser.tabs.get(source.id).catch(()=>null);
    if(latest&&active?.active&&active.url===t.sourceUrl&&sameScope(latest,active)&&!latest.active&&!latest.pinned&&!(latest.groupId>=0)&&!latest.audible&&latest.url===child.url&&latest.status==='complete')await browser.tabs.remove(id);
  }
}));
browser.tabs.onRemoved.addListener(id=>{localMetadataJobs.delete(id);transientTabs.delete(id);for(const [k,v] of transientTabs)if(v.sourceId===id)transientTabs.delete(k);});
async function reconcileLocal(s,c,explicit=false){
  if(c.mode==='paused'&&!explicit) return 0;
  const capturePolicy=explicit&&c.mode==='paused'?{...c,mode:'passive'}:c;
  const cfg=await browser.storage.local.get(DEFAULTS);
  let count=0;
  for(const tab of await browser.tabs.query({})){
    if(skip(tab,cfg))continue;
    const group=await nativeGroup(tab);
    if(explicit ? await captureRich(s,tab,capturePolicy,false,transientTabs.get(tab.id)?.host) : LocalCore.capture(s,{...tab,group,category:categorize(tab),...(await metadataAllowed(cfg)?metadataFor(tab):{})},capturePolicy,Date.now(),false,transientTabs.get(tab.id)?.host))count++;
  }
  await persistLocal(s);return count;
}
const reconcileEvent=()=>localEvent(reconcileLocal);
browser.runtime.onStartup.addListener(reconcileEvent);
browser.runtime.onInstalled.addListener(reconcileEvent);
if(browser.tabGroups?.onCreated)browser.tabGroups.onCreated.addListener(reconcileEvent);
if(browser.tabGroups?.onUpdated)browser.tabGroups.onUpdated.addListener(reconcileEvent);
if(browser.tabGroups?.onRemoved)browser.tabGroups.onRemoved.addListener(reconcileEvent);
browser.tabs.onUpdated.addListener((id,change)=>{if('groupId' in change)reconcileEvent();});
browser.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes.deployment?.newValue==='local')reconcileEvent();});
browser.alarms.create('local-retention',{periodInMinutes:5});
browser.alarms.onAlarm.addListener(a=>{if(a.name==='local-retention')localEvent(async(s,c)=>{await reconcileLocal(s,c);await persistLocal(s);});});
browser.runtime.onMessage.addListener((m,sender)=>{
  if(!m?.localAction||sender.id!==browser.runtime.id||!sender.url?.startsWith(browser.runtime.getURL('')))return;
  return localRun(async(s,c)=>{
    if(m.localAction==='captureOpen'){return {ok:true,count:await reconcileLocal(s,c,true)};}
    if(m.localAction==='list') {await persistLocal(s);return {state:s,cfg:c};}
    if(m.localAction==='policy'){const p=m.policy; if(!['paused','passive','transient'].includes(p.mode)||!Number.isInteger(p.hours)||p.hours<1||p.hours>720||!Number.isInteger(p.limit)||p.limit<1||p.limit>5000||!Array.isArray(p.sources)||!Array.isArray(p.exclusions)||!Array.isArray(p.dedupe))throw Error('Invalid policy');await browser.storage.local.set({localPolicy:p});if(p.mode==='paused'||p.mode!==c.mode)transientTabs.clear();if(c.mode==='paused'&&p.mode!=='paused')await reconcileLocal(s,p);}
    else if(m.localAction==='saveTab'){const tab=await browser.tabs.get(m.id);if(!await captureRich(s,tab,c,true))throw Error('URL not eligible');}
    else if(m.localAction==='saveLink'){if(!LocalCore.capture(s,{url:m.url,title:m.url,category:categorize({url:m.url,title:m.url})},c,Date.now(),true))throw Error('URL not eligible');}
    else if(m.localAction==='renameGroup'){
      const name=String(m.name||'').trim();if(!name||name.length>120||/[\x00-\x1f\x7f]/.test(name))throw Error('Invalid group name');
      if(name==='category_stream'||m.group==='category_stream')throw Error('Stream is reserved');
      if(name===m.group)return {ok:true};
      for(const i of Object.values(s.items))if((i.manual_group||i.group||i.category||'Other')===name)throw Error('Group already exists');
      for(const i of Object.values(s.items))if((i.manual_group||i.group||i.category||'Other')===m.group)i.manual_group=name;
      if((s.protectedGroups||[]).includes(m.group))s.protectedGroups=s.protectedGroups.map(g=>g===m.group?name:g);
    }
    else if(m.localAction==='move'){const item=Object.values(s.items).find(i=>i.url===m.url);if(!item)throw Error('Unknown URL');if(m.automatic)delete item.manual_group;else if(m.group==='category_stream'){item.manual_group='category_stream';item.state='stream';item.firstSeen=Date.now();}else {item.manual_group=String(m.group||'').slice(0,120);item.state='saved';}}
    else if(m.localAction==='protectGroup'){const groups=new Set(s.protectedGroups||[]);if(m.protected)groups.add(m.group);else groups.delete(m.group);s.protectedGroups=[...groups];}
    else if(m.localAction==='burnUrls'){
      const cfg=await browser.storage.local.get(DEFAULTS);
      const source=await authorizedQueueSender(sender,cfg,true);
      if(!source||!isLocalQueueUrl(source.url)||!Array.isArray(m.urls)||m.urls.length>10000)throw Error('Invalid burn request');
      const destinations=new Set(m.urls.map(url=>parseWebUrl(url)?.href).filter(Boolean));
      const candidates=(await browser.tabs.query({})).filter(tab=>matchingBurnTab(tab,source,destinations,cfg));
      const burned=LocalCore.burnUrls(s,m.urls);await persistLocal(s);
      const acknowledged=new Set(burned.map(url=>parseWebUrl(url)?.href).filter(Boolean));
      let closed=0,failed=0;
      for(const candidate of candidates)try{const current=await browser.tabs.get(candidate.id);if(matchingBurnTab(current,source,acknowledged,cfg)&&current.url===candidate.url){await browser.tabs.remove(current.id);closed++;}}catch(_){failed++;}
      return {ok:true,burned:burned.length,closed,failed};
    }
    else if(m.localAction==='rss'){const disabled=new Set(s.rssDisabled||[]);if(m.enabled)disabled.delete(m.group);else disabled.add(m.group);s.rssDisabled=[...disabled];}
    else if(m.localAction==='toggleProtect'&&Object.hasOwn(s.items,m.key)){const i=s.items[m.key];if(i.state==='protected'){i.state='saved';i.protected=false;}else i.protected=!i.protected;}
    else if(m.localAction==='toggleSave'&&Object.hasOwn(s.items,m.key)){const i=s.items[m.key];if(i.state==='saved'){i.state='stream';i.firstSeen=Date.now();}else if(i.state!=='protected')i.state='saved';}
    else if(['saved','protected'].includes(m.localAction)&&Object.hasOwn(s.items,m.key)){s.items[m.key].state=m.localAction;}
    else throw Error('Unknown action');await persistLocal(s);return {ok:true};
  });
});
