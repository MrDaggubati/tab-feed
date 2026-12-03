const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../extension');
const source=name=>fs.readFileSync(path.join(root,name),'utf8');
test('no website content consent or extraction scripts',()=>{
  const manifest=JSON.parse(source('manifest.json'));
  assert.ok(!JSON.stringify(manifest).includes('websiteContent'));
  assert.ok(!manifest.content_scripts);
  for(const name of ['metadata.js','metadata-page.js','reader-page.js'])assert.ok(!fs.existsSync(path.join(root,name)));
  const scripts=fs.readdirSync(root).filter(n=>n.endsWith('.js')).map(source).join('\n');
  assert.equal((scripts.match(/\.executeScript\(/g)||[]).length,1);
  assert.match(source('navigation.js'),/if \(tab.incognito \|\| !isQueueUrl\(tab.url, cfg\)\) return/);
  assert.match(source('navigation.js'),/file: 'queue-navigation.js'/);
  assert.ok(!scripts.includes('tabfeed-read-article'));
  assert.equal((scripts.match(/permissions\.request\(/g)||[]).length,1);
  assert.match(source('popup.js'),/origins: \[hostPermission\(server\)\]/);
});

test('manifest permission budget is exact and website access is optional',()=>{
  const manifest=JSON.parse(source('manifest.json'));
  assert.deepEqual([...manifest.permissions].sort(),['alarms','cookies','storage','tabGroups','tabs'].sort());
  assert.deepEqual([...manifest.optional_permissions].sort(),['http://*/*','https://*/*'].sort());
  assert.equal(manifest.host_permissions,undefined);
  assert.equal(manifest.optional_host_permissions,undefined);
  assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions,{required:['browsingActivity']});
  const scripts=fs.readdirSync(root).filter(n=>n.endsWith('.js')).map(source).join('\n');
  assert.doesNotMatch(scripts,/\b(?:browser|chrome)\s*\.\s*(?:cookies|scripting|webRequest|history)\b/);
});
