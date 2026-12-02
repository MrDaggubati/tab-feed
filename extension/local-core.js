/* Browser-local queue. No page access or network operations. */
const LocalCore = (() => {
  const defaults = {mode:'paused', hours:72, limit:200, sources:['chatgpt.com','claude.ai','linkedin.com','gemini.google.com'], exclusions:['github.com/*/*/actions/runs/**'], dedupe:[]};
  const glob = (pattern, value) => new RegExp('^'+pattern.split(/(\*\*|\*)/).map(x=>x==='**'?'.*':x==='*'?'[^/]*':x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('')+'$','i').test(value);
  function identity(raw, cfg, manual=false) {
    let u; try {u=new URL(raw);} catch (_) {return null;}
    if (!['http:','https:'].includes(u.protocol)||u.username||u.password||raw.length>16384) return null;
    if ([...u.searchParams.keys()].some(k=>/^(token|access_token|id_token|code|password|secret|api[_-]?key|signature|sig|x-amz-.*)$/i.test(k))) return null;
    const path=u.host+u.pathname;
    if (!manual && cfg.exclusions.some(p=>glob(p,path))) return null;
    for (const rule of cfg.dedupe) {
      if (typeof rule.pattern==='string' && glob(rule.pattern,path) && Number.isInteger(rule.keep) && rule.keep>0) return u.origin+'/'+u.pathname.split('/').filter(Boolean).slice(0,rule.keep).join('/');
    }
    return u.href;
  }
  function cleanMetadata(tab){
    const out={};
    for(const [k,n] of Object.entries({description:1000,canonical:2048,preview_url:2048,author:300,publisher:300,content_type:120,published:80,modified:80,keywords:1000,headings:1000,language:40})){
      if(typeof tab[k]!== 'string'||!tab[k].trim())continue;
      if(['canonical','preview_url'].includes(k)&&!identity(tab[k],defaults,true))continue;
      out[k]=tab[k].trim().slice(0,n);
    }
    for(const [k,n] of [['favicon',22000],['preview',88000]])if(typeof tab[k]==='string'&&tab[k].length<=n&&/^data:image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/.test(tab[k]))out[k]=tab[k];
    return out;
  }
  function prune(state,cfg,now) {
    const stream=Object.entries(state.items).filter(([,v])=>v.state==='stream'&&!v.protected&&!(state.protectedGroups||[]).includes(groupOf(v))).sort((a,b)=>b[1].firstSeen-a[1].firstSeen);
    stream.forEach(([k,v],i)=>{if(i>=cfg.limit||now-v.firstSeen>=cfg.hours*3600000){delete state.items[k];}});
  }
  function capture(state,tab,cfg,now,manual=false,source=null){
    if(tab.incognito||(!manual&&cfg.mode==='paused'))return null;
    const key=identity(tab.url,cfg,manual); if(!key)return null;
    const old=state.items[key]; if(old?.state==='burned'&&!manual)return null;
    const native=typeof tab.group==='string'&&tab.group&&tab.group!=='category_stream'&&!source;
    const group=source?'':(tab.group||old?.group||'');
    if(old && !manual && old.state!=='stream'){if(old.url===tab.url)Object.assign(old,tab.title?{title:tab.title}:{},cleanMetadata(tab),native?{group:tab.group}:{});return key;}
    const sources=[...new Set([...(old?.sources||[]),...(source?[source]:[])])].slice(-20);
    state.items[key]={...old,url:old?.url||tab.url,title:old?.url && old.url!==tab.url ? old.title : (tab.title||old?.title||tab.url),category:old?.category||tab.category||"Other",group,...(old?.url && old.url!==tab.url ? {} : cleanMetadata(tab)),state:manual?(old?.state==='protected'?'protected':'saved'):native&&!old?.manual_group?'saved':old?.state||'stream',firstSeen:manual&&old?.state==='burned'?now:old?.firstSeen??now,sources};
    prune(state,cfg,now);return state.items[key]?key:null;
  }
  function groupOf(i){return i.manual_group||i.group||(i.state==='stream'?'category_stream':i.category||'Other');}
  function burnUrls(state, urls) {
    const burned=[];
    for(const i of Object.values(state.items)) if(urls.includes(i.url)&&i.state!=='burned'&&i.state!=='protected'&&!i.protected&&!(state.protectedGroups||[]).includes(groupOf(i))) {i.state='burned';burned.push(i.url);}
    return burned;
  }
  return {defaults,identity,prune,capture,glob,groupOf,burnUrls,cleanMetadata};
})();
if(typeof module!=='undefined')module.exports=LocalCore;
