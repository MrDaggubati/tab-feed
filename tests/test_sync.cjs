const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
function fixture(tabs=[]){
  let now=0,id=0;const timers=new Map(),calls=[];const event=()=>({addListener(){}});
  const cfg={serverUrl:'http://localhost:8787',token:'test-token',metadataEnabled:false};
  const browser={tabs:{query:async()=>tabs,onCreated:event(),onAttached:event(),onRemoved:event(),onUpdated:event()},
    storage:{local:{get:async()=>cfg,set:async()=>{}},onChanged:event()},permissions:{onAdded:event(),onRemoved:event()},
    tabGroups:{get:async()=>({title:'Native group'}),onUpdated:event(),onRemoved:event()},
    runtime:{onMessage:event(),onStartup:event(),onInstalled:event()},alarms:{create(){},onAlarm:event()}};
  const ctx=vm.createContext({browser,URL,TextEncoder,TABFEED_DEFAULTS:cfg,CATEGORIES:[],FALLBACK_CATEGORY:'Other',
    setTimeout:(fn,delay)=>{timers.set(++id,{fn,at:now+delay});return id;},clearTimeout:key=>timers.delete(key),
    metadataAllowed:async()=>false,resetMetadata(){},pumpMetadata(){},invalidateMetadata(){},injectOpenQueues:async()=>{},
    requestJson:async(url,opts)=>{calls.push(JSON.parse(opts.body));return {ok:true};}});
  for(const name of ['navigation.js','background.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension',name),'utf8'),ctx);
  // Substitute the network operation after loading the real scheduling/collection code.
  ctx.requestJson=async(url,opts)=>{calls.push(JSON.parse(opts.body));return {ok:true};};
  ctx.injectOpenQueues=async()=>{};
  const advance=ms=>{const end=now+ms;while(true){const next=[...timers.entries()].sort((a,b)=>a[1].at-b[1].at)[0];if(!next||next[1].at>end)break;now=next[1].at;timers.delete(next[0]);next[1].fn();}now=end;};
  return {ctx,advance,calls,now:()=>now};
}
test('sync debounce is 500ms with a 2s maximum under continuous events',()=>{
  const f=fixture(),runs=[];f.ctx.sync=async()=>{runs.push(f.now());};
  f.ctx.schedule();f.advance(499);assert.equal(runs.length,0);f.advance(1);assert.deepEqual(runs,[500]);
  f.ctx.schedule();for(let i=0;i<6;i++){f.advance(300);f.ctx.schedule();}f.advance(200);assert.deepEqual(runs,[500,2500]);
});
test('capture excludes blank, private and own URLs and preserves native group',async()=>{
  const f=fixture([{id:1,url:'https://example.test/a',title:'A',groupId:42},{id:2,url:'about:blank'},
    {id:3,url:'https://private.test/',incognito:true},{id:4,url:'http://localhost:8787/queue?token=test-token'},
    {id:5,url:'https://example.test/b',title:'B'}]);
  const result=await f.ctx.collect({serverUrl:'http://localhost:8787',metadataEnabled:false});
  assert.deepEqual(JSON.parse(JSON.stringify(result.map(t=>[t.title,t.group]))),[['A','Native group'],['B','']]);
  await f.ctx.sync();assert.equal(f.calls.length,1);assert.equal(f.calls[0].tabs.length,2);
});
