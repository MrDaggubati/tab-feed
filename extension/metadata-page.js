// Opt-in metadata only, top frame. Never extract page bodies or fetch remote data.
(() => {
  const clean = (v, n=1000) => typeof v === 'string' ? v.replace(/\s+/g,' ').trim().slice(0,n) : '';
  const meta = s => clean(document.querySelector(s)?.getAttribute('content'));
  const nodes = [];
  for (const script of [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0,20)) {
    if (script.textContent.length > 100000) continue;
    try {
      const visit = (v, depth=0) => {
        if (!v || typeof v !== 'object' || depth > 3 || nodes.length >= 100) return;
        if (Array.isArray(v)) { v.slice(0,100).forEach(x=>visit(x,depth+1)); return; }
        nodes.push(v); visit(v['@graph'],depth+1); visit(v.mainEntity,depth+1);
      };
      visit(JSON.parse(script.textContent));
    } catch (_) { /* invalid metadata */ }
  }
  const type = n => [].concat(n['@type'] || []).map(x=>clean(x,100)).join(', ');
  const primary = nodes.find(n=>/Article|BlogPosting|TechArticle|VideoObject|SoftwareApplication|Product|NewsArticle|HowTo/i.test(type(n))) || nodes.find(n=>n.description || n.headline) || {};
  const names = v => [].concat(v || []).slice(0,10).map(x=>clean(typeof x==='string'?x:x?.name,120)).filter(Boolean).join(', ');
  const keywords = v => [].concat(v || []).slice(0,20).map(x=>clean(typeof x==='string'?x:x?.name,120)).filter(Boolean).join(', ');
  const canonical = document.querySelector('link[rel="canonical"]')?.href || '';
  const description = clean(primary.description) || meta('meta[property="og:description" i]') || meta('meta[name="twitter:description" i]') || meta('meta[name="description" i]');
  const headings = [...document.querySelectorAll('main h1, main h2, article h1, article h2, h1')].slice(0,8).map(x=>clean(x.textContent,160)).filter(Boolean).join(' · ');
  const image = [].concat(primary.image || []).map(x=>typeof x==='string'?x:x?.url||x?.contentUrl).find(Boolean);
  let preview_url = ''; try { const u=new URL(meta('meta[property="og:image" i]')||meta('meta[name="twitter:image" i]')||image||'',location.href); if ((image||meta('meta[property="og:image" i]')||meta('meta[name="twitter:image" i]')) && ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password) preview_url=u.href; } catch (_) {}
  return {url:location.href, preview_url, description, canonical, author:names(primary.author)||meta('meta[name="author" i]'), publisher:names(primary.publisher)||meta('meta[property="og:site_name" i]'), content_type:type(primary)||meta('meta[property="og:type" i]'), published:clean(primary.datePublished,80)||meta('meta[property="article:published_time" i]'), modified:clean(primary.dateModified,80)||meta('meta[property="article:modified_time" i]'), keywords:keywords(primary.keywords)||meta('meta[name="keywords" i]'), headings, language:clean(document.documentElement.lang,40)};
})();
