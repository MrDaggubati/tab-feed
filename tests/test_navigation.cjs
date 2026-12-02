const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const code = fs.readFileSync(path.join(__dirname, '../extension/navigation.js'), 'utf8');
const cfg = {serverUrl:'http://localhost:8787', token:'test-token'};
const source = {id:1, windowId:1, url:cfg.serverUrl+'/queue?token='+cfg.token, cookieStoreId:'firefox-default'};
const target = 'https://example.org/article';
const tab = (id, opts={}) => ({id,windowId:2,url:target,cookieStoreId:'firefox-default',...opts});
function fixture(extra=[], handler=async()=>({ok:true,burned:[target]})) {
  const tabs=[source,...extra], calls=[];
  const browser={runtime:{id:'test',getURL:p=>'moz-extension://test/'+p},storage:{local:{get:async()=>cfg}},tabs:{
    get:async id=>tabs.find(t=>t.id===id),query:async()=>tabs.slice(),
    update:async(id,opts)=>calls.push(['update',id,opts]),
    create:async opts=>{calls.push(['create',opts]); tabs.push({...opts,id:99});},
    ungroup:async ids=>{calls.push(['ungroup',...ids]); for(const id of ids) tabs.find(t=>t.id===id).groupId=-1;},
    remove:async id=>{calls.push(['remove',id]); tabs.splice(tabs.findIndex(t=>t.id===id),1);}},
    windows:{update:async(id,opts)=>calls.push(['focus',id,opts])}};
  const fetch=async (url,opts)=>{calls.push(['fetch',url,opts]);const result=await handler(url,opts,tabs);return {ok:true,json:async()=>result};};
  const ctx=vm.createContext({browser,URL,AbortController,setTimeout,clearTimeout,fetch,TABFEED_DEFAULTS:cfg}); vm.runInContext(code,ctx);
  const sender={id:'test',tab:source,url:source.url,frameId:0};
  return {calls,ctx,sender,tabs,go:(url=target,s=sender)=>ctx.enqueueNavigation({url},s),
    burn:(urls=[target],s=sender,csrf='a'.repeat(64))=>ctx.enqueueBurn({urls,csrf},s)};
}
test('prefer pinned and focus its window',async()=>{const f=fixture([tab(2,{lastAccessed:999}),tab(3,{pinned:true,windowId:4})]);assert.equal((await f.go()).ok,true);assert.equal(f.calls[0][1],3);assert.equal(f.calls[1][1],4);});
test('prefer most recent unpinned',async()=>{const f=fixture([tab(2,{lastAccessed:1}),tab(3,{lastAccessed:5})]);await f.go();assert.equal(f.calls[0][1],3);});
test('create only once on repeated clicks',async()=>{const f=fixture();await Promise.all([f.go(),f.go()]);assert.equal(f.calls.filter(c=>c[0]==='create').length,1);assert.equal(f.calls[2][1],99);});
test('private and other container tabs are not reused',async()=>{const f=fixture([tab(2,{incognito:true}),tab(3,{cookieStoreId:'firefox-container-1'})]);await f.go();assert.equal(f.calls[0][0],'create');assert.equal(f.calls[0][1].cookieStoreId,source.cookieStoreId);});
test('reject wrong origin, token, frame and unsafe destination',async()=>{const f=fixture();for(const s of [{...f.sender,url:'http://localhost:9999/queue?token=test-token'},{...f.sender,url:cfg.serverUrl+'/queue?token=wrong'},{...f.sender,frameId:1}])assert.equal((await f.go(target,s)).ok,false);assert.equal((await f.go('javascript:alert(1)')).ok,false);assert.equal(f.calls.length,0);});
test('exclude own server origin, not other ports',()=>{const f=fixture();assert.equal(f.ctx.isTabFeedUrl(source.url,cfg),true);assert.equal(f.ctx.isTabFeedUrl('http://localhost:9999/queue',cfg),false);});

test('burn closes only acknowledged unpinned tabs in the same container',async()=>{
  const other='https://example.org/other';
  const f=fixture([tab(2),tab(3,{pinned:true}),tab(4,{incognito:true}),tab(5,{cookieStoreId:'firefox-container-1'}),tab(6,{url:other})]);
  const result=await f.burn([target,other]);
  assert.equal(result.ok,true);assert.equal(result.closed,1);assert.equal(result.burned,1);
  assert.deepEqual(f.calls.filter(c=>c[0]==='remove').map(c=>c[1]),[2]);
  const req=f.calls.find(c=>c[0]==='fetch');assert.equal(req[1],cfg.serverUrl+'/api/burn');
  assert.equal(req[2].headers.Authorization,'Bearer '+cfg.token);
  assert.deepEqual(JSON.parse(req[2].body).urls,[target,other]);
});
test('burn never closes before acknowledgement or on failed/malformed acknowledgement',async()=>{
  for(const handler of [async()=>{throw new Error('offline');},async()=>({ok:true,burned:['https://unexpected.test/']}),async()=>({ok:false}),async()=>({ok:true,burned:[]})]){
    const f=fixture([tab(2)],handler);await f.burn();assert.equal(f.calls.filter(c=>c[0]==='remove').length,0);
  }
});
test('burn rechecks pinned state and URL and does not close newly opened tabs',async()=>{
  const f=fixture([tab(2),tab(3),tab(4)],async(_url,_opts,tabs)=>{
    tabs.find(t=>t.id===2).pinned=true;tabs.find(t=>t.id===3).url='https://changed.test/';tabs.push(tab(7));
    return {ok:true,burned:[target]};
  });
  assert.equal((await f.burn()).closed,1);assert.deepEqual(f.calls.filter(c=>c[0]==='remove').map(c=>c[1]),[4]);
});
test('burn rejects unauthorized queue and invalid form token before networking',async()=>{
  const f=fixture([tab(2)]);assert.equal((await f.burn([target],{...f.sender,frameId:1})).ok,false);
  assert.equal((await f.burn([target],f.sender,'wrong')).ok,false);assert.equal(f.calls.length,0);
});
test('repeated burns do not close tabs twice',async()=>{
  let requests=0;const f=fixture([tab(2)],async()=>({ok:true,burned:requests++===0?[target]:[]}));
  await Promise.all([f.burn(),f.burn()]);assert.equal(f.calls.filter(c=>c[0]==='remove').length,1);
});

const work = (f, action, urls=[target], sender=f.sender) => f.ctx.enqueueWorkspace({action,urls,csrf:'a'.repeat(64)},sender);
test('workspace status counts open pinned and grouped in the current container',async()=>{
  const f=fixture([tab(2,{groupId:2}),tab(3,{pinned:true}),tab(4,{incognito:true}),tab(5,{cookieStoreId:'other'})]);
  const r=await work(f,'status');assert.equal(r.states[target].open,2);assert.equal(r.states[target].pinned,1);assert.equal(r.states[target].grouped,1);assert.equal(f.calls.length,0);
});
test('close retains saved links and protects pinned and isolated tabs',async()=>{
  const f=fixture([tab(2),tab(3,{pinned:true}),tab(4,{cookieStoreId:'other'})],async()=>({ok:true,retained:[target]}));
  const r=await work(f,'close');assert.equal(r.changed,1);assert.equal(f.calls[0][1],cfg.serverUrl+'/api/retained');assert.deepEqual(f.calls.filter(c=>c[0]==='remove').map(c=>c[1]),[2]);
});
test('close never proceeds without retained acknowledgement',async()=>{
  for(const handler of [async()=>({ok:true,retained:[]}),async()=>{throw Error('offline')},async()=>({ok:true,retained:['https://bad.test/']})]){
    const f=fixture([tab(2)],handler);await work(f,'close');assert.equal(f.calls.filter(c=>c[0]==='remove').length,0);
  }
});
test('ungroup changes native grouping only',async()=>{
  const f=fixture([tab(2,{groupId:5}),tab(3,{groupId:-1}),tab(4,{groupId:5,pinned:true})],async()=>({ok:true,retained:[target]}));
  assert.equal((await work(f,'ungroup')).changed,1);assert.deepEqual(f.calls.filter(c=>c[0]==='ungroup').map(c=>c[1]),[2]);assert.equal(f.tabs.length,4);
});
test('workspace rejects wrong origin and frame',async()=>{
  const f=fixture([tab(2)]);assert.equal((await work(f,'close',[target],{...f.sender,frameId:1})).ok,false);assert.equal(f.calls.length,0);
});
test('bulk burn sends explicit scope even for one link',async()=>{
  const f=fixture([tab(2)],async()=>({ok:true,burned:[]}));
  await f.ctx.enqueueBurn({urls:[target],csrf:'a'.repeat(64),scope:'bulk',group:'Core'},f.sender);
  const body=JSON.parse(f.calls.find(c=>c[0]==='fetch')[2].body);
  assert.equal(body.scope,'bulk');assert.equal(body.group,'Core');
  assert.equal(f.calls.filter(c=>c[0]==='remove').length,0);
});
test('workspace open requests reuse pending or existing local tab across popup clicks',async()=>{
  const f=fixture();
  vm.runInContext("browser.runtime.getURL = p => 'moz-extension://example-id/' + p",f.ctx);
  await Promise.all([f.ctx.enqueueOpenQueue('local'),f.ctx.enqueueOpenQueue('local')]);
  assert.equal(f.calls.filter(c=>c[0]==='create').length,1);
  f.tabs.at(-1).url+='?view=magazine#stream';
  await f.ctx.enqueueOpenQueue('local');
  assert.equal(f.calls.filter(c=>c[0]==='create').length,1);
});

test('standalone queue reuses article tabs, including pending navigation',async()=>{const f=fixture([tab(2,{url:'about:blank',pendingUrl:target})]);f.tabs[0].url='moz-extension://test/local-queue.html';const sender={...f.sender,url:f.tabs[0].url};assert.equal((await f.go(target,sender)).ok,true);assert.equal(f.calls[0][1],2);assert.equal(f.calls.filter(c=>c[0]==='create').length,0);assert.equal((await f.go(target,{...sender,url:'moz-extension://test/popup.html'})).ok,false);});
