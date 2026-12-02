import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash,webcrypto} from 'node:crypto';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {normalizePackageHeader,createPackageExtractor} from '../src/via-one/node-package-extractor.js';
import {canonicalUpdateBytes,createUpdateVerifier} from '../src/via-one/update-verifier.js';

const hash=b=>createHash('sha256').update(b).digest('hex');
const now=1700000000000;
const target={edition:'founder',module_id:'workbench',channel:'stable',platform:'windows-x64',contract:'via.module.v1'};
const policy={highest_sequence:0,minimum_version:'0.0.0'};
const file=(path,bytes=Buffer.from('abc'))=>({path,size:bytes.length,sha256:hash(bytes)});
const header=(files,entrypoint=files[0]?.path)=>({schema:'via.one.package.v1',entrypoint,files});
function pack(h,payload){
 const json=Buffer.from(JSON.stringify(h)),prefix=Buffer.alloc(12);
 prefix.write('VIA-PKG1');prefix.writeUInt32LE(json.length,8);
 return Buffer.concat([prefix,json,...payload]);
}
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'via-package-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const raw=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('hex');
 const verifier=createUpdateVerifier({trustedKeys:[{id:'release-key',channel:'stable',public_key:raw}],subtle:webcrypto.subtle,now:()=>now});
 let allowed=true;
 const extractor=await createPackageExtractor({root,target,verifier,admit:async q=>allowed||q.action!=='complete_extraction'});
 const source=join(root,'input');
 const parent=join(root,'founder','workbench','stable','windows-x64');
 async function input(bytes){
  await writeFile(source,bytes);
  const manifest={schema:'via.one.update.v1',product:'via-one',module_id:'workbench',channel:'stable',platform:'windows-x64',contract:'via.module.v1',version:'1.0.0',sequence:1,issued_at:now-1000,expires_at:now+1000,key_id:'release-key',artifact:{id:'package',sha256:hash(bytes),size:bytes.length,commit:'a'.repeat(40)}};
  return {manifest,signature:sign(null,canonicalUpdateBytes(manifest),privateKey).toString('hex')};
 }
 return {root,source,parent,extractor,input,denyCompletion:()=>allowed=false};
}
test('Windows traversal, ADS, reserved names and unsafe separators are rejected',()=>{
 for(const path of ['../evil','C:/evil','/evil','dir\\evil','a:stream','CON.exe','dir/NUL','a.','a ','dir//a','a/../b','COM1.txt','LPT9','file\n','dir/file\r','name\t']){
  assert.throws(()=>normalizePackageHeader(header([file(path)])),{code:'VIA_PACKAGE_PATH_INVALID'});
 }
});
test('case collisions and file-directory collisions are rejected in either order',()=>{
 for(const paths of [['a','A'],['Dir/a','dir/b'],['a','a/b'],['a/b','a']]){
  assert.throws(()=>normalizePackageHeader(header(paths.map(p=>file(p)))),{code:'VIA_PACKAGE_PATH_COLLISION'});
 }
 assert.throws(()=>normalizePackageHeader(header([file('a')],'A')),{code:'VIA_PACKAGE_ENTRYPOINT_INVALID'});
});
test('real signed package extracts exact files, including empty files, without launch rights',async t=>{
 const f=await fixture(t),a=Buffer.from('abc'),b=Buffer.alloc(0);
 const env=await f.input(pack(header([file('VIA.exe',a),file('assets/empty.txt',b)]),[a,b]));
 const r=await f.extractor.extract(env,policy,f.source);
 assert.equal(r.state,'candidate_extracted');assert.equal(r.launchable,false);
 assert.equal(r.execution_authorized,false);assert.equal(r.entrypoint,'VIA.exe');
 assert.deepEqual(await readFile(join(r.directory,'VIA.exe')),a);
 assert.deepEqual(await readFile(join(r.directory,'assets','empty.txt')),b);
});
test('signed traversal attempt is denied before staging',async t=>{
 const f=await fixture(t),b=Buffer.from('abc');
 const env=await f.input(pack(header([file('../escape',b)]),[b]));
 await assert.rejects(f.extractor.extract(env,policy,f.source),{code:'VIA_PACKAGE_PATH_INVALID'});
 assert.deepEqual(await readdir(f.root),['input']);
});
test('file hash mismatch removes candidate',async t=>{
 const f=await fixture(t),a=Buffer.from('abc'),b=Buffer.from('xyz');
 const env=await f.input(pack(header([file('VIA.exe',a)]),[b]));
 await assert.rejects(f.extractor.extract(env,policy,f.source),{code:'VIA_PACKAGE_FILE_HASH_MISMATCH'});
 assert.deepEqual(await readdir(f.parent),[]);
});
test('wrong artifact digest and revoked completion clean staged files',async t=>{
 const f=await fixture(t),a=Buffer.from('abc'),b=Buffer.from('xyz');
 const env=await f.input(pack(header([file('VIA.exe',a)]),[a]));
 await writeFile(f.source,pack(header([file('VIA.exe',b)]),[b]));
 await assert.rejects(f.extractor.extract(env,policy,f.source),{code:'VIA_UPDATE_ARTIFACT_MISMATCH'});
 assert.deepEqual(await readdir(f.parent),[]);
 const good=await f.input(pack(header([file('VIA.exe',a)]),[a]));f.denyCompletion();
 await assert.rejects(f.extractor.extract(good,policy,f.source),{code:'VIA_PACKAGE_ADMISSION_DENIED'});
 assert.deepEqual(await readdir(f.parent),[]);
});
test('trailing payload bytes and forged signature are rejected',async t=>{
 const f=await fixture(t),a=Buffer.from('abc');
 const env=await f.input(pack(header([file('VIA.exe',a)]),[a,Buffer.from('x')]));
 await assert.rejects(f.extractor.extract(env,policy,f.source),{code:'VIA_PACKAGE_SIZE_INVALID'});
 await assert.rejects(f.extractor.extract({...env,signature:'0'.repeat(128)},policy,f.source),{code:'VIA_UPDATE_SIGNATURE_INVALID'});
 assert.deepEqual(await readdir(f.root),['input']);
});
