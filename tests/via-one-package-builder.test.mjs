import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign,webcrypto} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {buildViaPackage} from '../src/via-one/node-package-builder.js';
import {createPackageExtractor} from '../src/via-one/node-package-extractor.js';
import {createUpdateVerifier,canonicalUpdateBytes} from '../src/via-one/update-verifier.js';

async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'via-build-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const root=join(dir,'input'),destination=join(dir,'package.bin');
 await mkdir(root);await mkdir(join(root,'assets'));
 await writeFile(join(root,'VIA.exe'),'fixture only');
 await writeFile(join(root,'assets','empty.txt'),'');
 await writeFile(join(root,'assets','large.bin'),Buffer.alloc(4194304+17,42));
 await writeFile(join(root,'private.txt'),'excluded');
 const files=['VIA.exe','assets/large.bin','assets/empty.txt'];
 return {dir,root,destination,files,entrypoint:'VIA.exe'};
}
const hash=b=>createHash('sha256').update(b).digest('hex');
test('deterministic package, explicit allowlist, large and empty files',async t=>{
 const f=await fixture(t),first=await buildViaPackage(f),bytes=await readFile(f.destination);
 assert.equal(first.sha256,hash(bytes));assert.equal(first.size,bytes.length);assert.equal(first.fileCount,3);
 assert.equal(first.execution_authorized,false);
 const second=await buildViaPackage({...f,files:[...f.files].reverse(),destination:join(f.dir,'second.bin')});
 assert.equal(second.sha256,first.sha256);assert.deepEqual(await readFile(join(f.dir,'second.bin')),bytes);
 assert.equal(bytes.includes(Buffer.from('excluded')),false);
});
test('existing output never overwritten',async t=>{
 const f=await fixture(t);await writeFile(f.destination,'keep');
 await assert.rejects(buildViaPackage(f),{code:'EEXIST'});
 assert.equal(await readFile(f.destination,'utf8'),'keep');
 assert.deepEqual((await readdir(f.dir)).sort(),['input','package.bin']);
});
test('invalid path, collision, missing entrypoint and missing file fail',async t=>{
 const f=await fixture(t);
 for(const files of [['VIA.exe','../outside'],['VIA.exe','via.exe'],['assets/empty.txt']]){
  await assert.rejects(buildViaPackage({...f,files}));
 }
 await assert.rejects(buildViaPackage({...f,files:[...f.files,'missing.txt']}),{code:'ENOENT'});
 assert.deepEqual(await readdir(f.dir),['input']);
});
test('source symlink is rejected',async t=>{
 const f=await fixture(t);await symlink(join(f.root,'private.txt'),join(f.root,'link.txt'));
 await assert.rejects(buildViaPackage({...f,files:[...f.files,'link.txt']}),{code:'VIA_PACK_SOURCE_UNSAFE'});
 assert.deepEqual(await readdir(f.dir),['input']);
});
test('cancelled build does not publish',async t=>{
 const f=await fixture(t),controller=new AbortController();controller.abort();
 await assert.rejects(buildViaPackage({...f,signal:controller.signal}),{code:'VIA_PACK_CANCELLED'});
 assert.deepEqual(await readdir(f.dir),['input']);
});
test('real signed round trip through existing extractor',async t=>{
 const f=await fixture(t),p=await buildViaPackage(f),time=1700000000000;
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const raw=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('hex');
 const target={edition:'founder',module_id:'workbench',channel:'stable',platform:'windows-x64',contract:'via.module.v1'};
 const manifest={schema:'via.one.update.v1',product:'via-one',module_id:target.module_id,channel:target.channel,platform:target.platform,contract:target.contract,version:'1.0.0',sequence:1,issued_at:time-1000,expires_at:time+1000,key_id:'test-key',artifact:{id:'package',sha256:p.sha256,size:p.size,commit:'a'.repeat(40)}};
 const envelope={manifest,signature:sign(null,canonicalUpdateBytes(manifest),privateKey).toString('hex')};
 const verifier=createUpdateVerifier({trustedKeys:[{id:'test-key',channel:'stable',public_key:raw}],subtle:webcrypto.subtle,now:()=>time});
 const extractor=await createPackageExtractor({root:f.dir,target,verifier,admit:async()=>true});
 const result=await extractor.extract(envelope,{highest_sequence:0,minimum_version:'0.0.0'},f.destination);
 for(const path of f.files)assert.deepEqual(await readFile(join(result.directory,path)),await readFile(join(f.root,path)));
 assert.equal(result.launchable,false);assert.equal(result.fileCount,3);
});
