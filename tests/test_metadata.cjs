const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const source=name=>fs.readFileSync(path.join(__dirname,'../extension',name),'utf8');
const cfg={serverUrl:'http://localhost:8787',token:'test-token',metadataEnabled:true};
function fixture({consent=['websiteContent'],hostAccess=true,handler=async()=>new Response(new Uint8Array([137,80,78,71,13,10,26,10]),{headers:{'Content-Type':'image/png'}})}={}){
  const requests=[];
  const browser={permissions:{getAll:async()=>({data_collection:consent}),contains:async()=>hostAccess}};
  const ctx=vm.createContext({browser,URL,AbortController,setTimeout,clearTimeout,Uint8Array,btoa,TABFEED_DEFAULTS:cfg,
    fetch:async(url,opts)=>{requests.push([url,opts]);return handler(url,opts);}});
  vm.runInContext(source('navigation.js'),ctx);vm.runInContext(source('metadata.js'),ctx);
  return {ctx,requests};
}
test('metadata requires user opt-in, site access and supported data consent',async()=>{
  assert.equal(await fixture().ctx.metadataAllowed({...cfg,metadataEnabled:false}),false);
  assert.equal(await fixture({consent:[]}).ctx.metadataAllowed(cfg),false);
  assert.equal(await fixture({hostAccess:false}).ctx.metadataAllowed(cfg),false);
  assert.equal(await fixture().ctx.metadataAllowed(cfg),true);
});
test('favicon uses bounded local data or same-origin unauthenticated raster fetch',async()=>{
  const f=fixture();const page='https://a.test/page';const icon='data:image/png;base64,iVBORw0KGgo=';
  assert.equal(await f.ctx.smallFavicon(page,icon),icon);
  assert.equal(await f.ctx.smallFavicon(page,'https://other.test/icon.png'),'');
  assert.equal(await f.ctx.smallFavicon(page,'http://a.test/icon.png'),'');
  assert.equal(await f.ctx.smallFavicon(page,'data:image/svg+xml;base64,AAAA'),'');
  assert.equal(f.requests.length,0);
  assert.equal(await f.ctx.smallFavicon(page,'https://a.test/favicon.png'),icon);
  assert.equal(f.requests[0][1].credentials,'omit');assert.equal(f.requests[0][1].redirect,'error');
});
test('oversized and non-raster favicon responses are rejected',async()=>{
  for(const handler of [async()=>new Response(new Uint8Array(16385),{headers:{'Content-Type':'image/png'}}),
    async()=>new Response('<svg/>',{headers:{'Content-Type':'image/svg+xml'}})]){
    assert.equal(await fixture({handler}).ctx.smallFavicon('https://a.test/','https://a.test/icon'),'');
  }
});

test('page metadata extracts bounded structured fields without page bodies',()=>{
  const node={textContent:JSON.stringify({'@graph':[{'@type':'Article',description:'Structured description',author:{name:'Writer'},publisher:{name:'Publisher'},keywords:['one','two'],datePublished:'2026-01-01'}]})};
  const document={documentElement:{lang:'en'},querySelector:s=>s.includes('canonical')?{href:'https://example.org/canonical'}:null,querySelectorAll:s=>s.includes('ld+json')?[node]:[{textContent:'Heading'}]};
  const result=vm.runInNewContext(source('metadata-page.js'),{document,location:{href:'https://example.org/page'}});
  assert.equal(result.author,'Writer');assert.equal(result.publisher,'Publisher');assert.equal(result.keywords,'one, two');assert.equal(result.description,'Structured description');assert.equal(result.headings,'Heading');assert.equal(result.canonical,'https://example.org/canonical');
});
