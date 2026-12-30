import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join,resolve} from 'node:path';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync,linkSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {collectLabWorkerInventory,stageLabWorkerInventory} from '../scripts/max3-lab-worker-inventory.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const repo=realpathSync.native(fileURLToPath(new URL('../',import.meta.url)));
function temporary(t){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'mel-inventory-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 return root;
}
test('real worker staged with deterministic exact inventory, minimal package and only the pinned ESM parser dependency',async t=>{
 const root=temporary(t),output=join(root,'bundle');
 const a=collectLabWorkerInventory(repo),b=collectLabWorkerInventory(repo);
 assert.equal(a.inventorySha256,b.inventorySha256);
 assert.deepEqual(a.inventoryBytes,b.inventoryBytes);
 const staged=stageLabWorkerInventory(repo,output);
 assert.equal(staged.inventory_sha256,a.inventorySha256);
 const inv=JSON.parse(readFileSync(join(output,'code-inventory.json'),'utf8'));
 assert.equal(inv.files.length,staged.files);
 assert.ok(inv.files.length>20);
 for(const item of inv.files){
  if(!item.path.startsWith('node_modules/'))assert.match(item.path,/^(?:package\.json|(?:src|scripts)\/.*\.m?js)$/);
  assert.equal(hash(readFileSync(join(output,'code',item.path))),item.sha256);
 }
 assert.equal(readFileSync(join(output,'code','package.json'),'utf8'),'{"type":"module"}');
 assert.deepEqual(inv.files.filter(f=>f.path.startsWith('node_modules/')).map(f=>f.path),
   ['node_modules/acorn/acorn.mjs','node_modules/acorn/package.json']);
 assert.equal(hash(readFileSync(join(output,'code','node_modules/acorn/acorn.mjs'))),
   'b4c8c70200e72bae33cf1085e0ecb1e792c1b6924ed50cab817caf14f51bb249');
 const {auditEditContract,validAuditReplacement}=await import(pathToFileURL(join(output,'code','src/max3/audit-edit-contracts.js')).href);
 const c=auditEditContract('MEL-AUDIT-03');
 assert.equal(await validAuditReplacement(c,c.expected),true);
 assert.equal(await validAuditReplacement(c,'throw 42'),false);
 assert.ok(!existsSync(join(output,'code','tests')));
 const worker=await import(pathToFileURL(join(output,'code','scripts','max3-lab-command-worker.mjs')).href);
 assert.equal(typeof worker.createPinnedLabCommandWorker,'function');
 const provision=await import(pathToFileURL(join(output,'code','scripts','max3-lab-mission-provision.mjs')).href);
 assert.equal(typeof provision.validatePinnedLabProvisionInput,'function');
 assert.throws(()=>worker.validatePinnedLabWorkerInput({}),/INPUT_REFUSED/);
 assert.throws(()=>stageLabWorkerInventory(repo,output),/EEXIST/);
 assert.throws(()=>stageLabWorkerInventory(repo,join(repo,'invalid-output')),/OUTPUT_REFUSED/);
});
test('staging parses without running candidate code; rejects external or escaping static imports and hardlinks',t=>{
 const root=temporary(t),source=join(root,'source');
 mkdirSync(join(source,'scripts'),{recursive:true});mkdirSync(join(source,'src'));
 const entry=join(source,'scripts','max3-lab-command-worker.mjs'),dep=join(source,'src','gate.js');
 writeFileSync(dep,"throw Error('must never execute'); export const gate=1;");
 writeFileSync(join(source,'scripts','max3-lab-mission-provision.mjs'),'export const provision=1;');
 writeFileSync(entry,"import {gate} from '../src/gate.js'; export {gate};");
 assert.equal(collectLabWorkerInventory(source).files.size,4);
 for(const spec of ['acorn','../tests/fixture.mjs','../../outside.mjs','https://invalid.example/a.js','../src/gate.js?x']){
  writeFileSync(entry,"import "+JSON.stringify(spec)+";");
  assert.throws(()=>collectLabWorkerInventory(source),/IMPORT_REFUSED/);
 }
 writeFileSync(entry,"export {gate} from '../src/gate.js';");
 linkSync(dep,join(source,'src','alias.js'));
 assert.throws(()=>collectLabWorkerInventory(source),/FILE_REFUSED/);
});
