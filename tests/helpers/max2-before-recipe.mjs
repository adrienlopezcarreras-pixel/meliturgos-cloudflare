import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ROADMAP_RECERTIFICATION_PROFILES} from '../../src/roadmap/runtime-recertification.js';

// Exercise the first proposal even after its target ships. Only reconstruct
// the exact additive V7 insertions in memory. The installed tree is exercised
// independently (including the refusal to propose the same recipe twice).
export function beforeRecipe(id,path){
  const tool=ROADMAP_RECERTIFICATION_PROFILES[id];
  const file=new URL('../../'+path,import.meta.url);
  if(!tool)return readFileSync(file,'utf8');
  assert.equal(tool,'roadmap.'+id.toLowerCase()+'.verify');
  const content=readFileSync(file,'utf8');
  if(path==='tests/roadmap-recertification-'+id.toLowerCase()+'.test.mjs'){
    assert.ok(content.includes(tool));
    return null;
  }
  if(path==='src/roadmap/runtime-recertification.js'){
    const entry='\n  "'+id+'": "'+tool+'",';
    assert.equal(content.split(entry).length,2);
    return content.replace(entry,'');
  }
  if(path==='src/capabilities/default-bus.js'){
    const prefix='\n  bus.discover({"id":"'+tool+'",';
    const start=content.indexOf(prefix),end=content.indexOf('\n));',start);
    assert.ok(start>=0&&end>start&&content.lastIndexOf(prefix)===start);
    return content.slice(0,start)+content.slice(end+4);
  }
  return content;
}
