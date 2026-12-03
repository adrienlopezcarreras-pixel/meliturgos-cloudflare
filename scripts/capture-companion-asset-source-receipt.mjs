// Source inventory only: never claim that a directory digest is the Cloudflare
// upload manifest, or that its files are the ones actually served by a version.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat,readdir,readFile,writeFile } from 'node:fs/promises';
import { resolve,join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { observeProductionProvenance } from './read-production-provenance.mjs';

const fail=code=>Object.assign(new Error(code),{code});
const sha=/^[a-f0-9]{40}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest=/^[a-f0-9]{64}$/;
export async function inventoryAssetSource(root){
  const entries=[];
  let total=0;
  async function walk(dir,parts){
    if(parts.length>32)throw fail('ASSET_SOURCE_LIMIT');
    if(!(await lstat(dir)).isDirectory())throw fail('ASSET_SOURCE_NOT_DIRECTORY');
    const names=(await readdir(dir)).sort();
    for(const name of names){
      if(!name||name.includes('\\')||[...name].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127))
        throw fail('ASSET_SOURCE_PATH_INVALID');
      const path=join(dir,name),next=[...parts,name],before=await lstat(path);
      if(before.isSymbolicLink())throw fail('ASSET_SOURCE_SYMLINK');
      if(before.isDirectory()){await walk(path,next);continue;}
      if(!before.isFile())throw fail('ASSET_SOURCE_NOT_REGULAR');
      total+=before.size;
      if(entries.length>=20000||total>2*1024**3)throw fail('ASSET_SOURCE_LIMIT');
      const hash=createHash('sha256');let bytes=0;
      for await(const chunk of createReadStream(path)){bytes+=chunk.length;hash.update(chunk);}
      const after=await lstat(path);
      if(!after.isFile()||after.ino!==before.ino||after.dev!==before.dev||
         bytes!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)
        throw fail('ASSET_SOURCE_CHANGED_DURING_READ');
      entries.push([next.join('/'),before.size,hash.digest('hex')]);
    }
  }
  await walk(resolve(root),[]);
  if(!entries.length)throw fail('ASSET_SOURCE_EMPTY');
  entries.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  return {source_tree_sha256:createHash('sha256').update(JSON.stringify(entries)).digest('hex'),
    source_file_count:entries.length,source_total_bytes:total};
}

export function bindAssetSourceReceipt(before,after,provenance,{expectedSha,runId,runAttempt}={}){
  if(!sha.test(expectedSha||'')||!/^[0-9]+$/.test(runId||'')||!/^[0-9]+$/.test(runAttempt||''))
    throw fail('ASSET_SOURCE_RECEIPT_IDENTITY_INVALID');
  for(const record of [before,after]){
    if(record?.source_sha!==expectedSha||record.run_id!==runId||record.run_attempt!==runAttempt||
       !digest.test(record.source_tree_sha256||'')||!Number.isSafeInteger(record.source_file_count)||record.source_file_count<1||
       !Number.isSafeInteger(record.source_total_bytes)||record.source_total_bytes<0)
      throw fail('ASSET_SOURCE_RECEIPT_INVALID');
  }
  if(before.source_tree_sha256!==after.source_tree_sha256||before.source_file_count!==after.source_file_count||
     before.source_total_bytes!==after.source_total_bytes)throw fail('ASSET_SOURCE_CHANGED_DURING_RELEASE');
  if(provenance?.proof_source!=='live-worker-and-cloudflare-deployment'||provenance.deployed_sha!==expectedSha||
     !uuid.test(provenance.cloudflare_version_id||''))throw fail('ASSET_SOURCE_DEPLOYMENT_UNPROVEN');
  return {schema:'mel.companion.asset-source-receipt/v1',source_sha:expectedSha,run_id:runId,run_attempt:runAttempt,
    cloudflare_version_id:provenance.cloudflare_version_id,source_tree_sha256:after.source_tree_sha256,
    source_file_count:after.source_file_count,source_total_bytes:after.source_total_bytes,
    source_inventory_stable:true,upload_manifest_verified:false,asset_content_verified:false,activation_approved:false};
}

async function main(){
  const mode=process.argv[2],file=process.argv[3],expectedSha=process.env.EXPECTED_SHA;
  const runId=process.env.GITHUB_RUN_ID,runAttempt=process.env.GITHUB_RUN_ATTEMPT;
  if(!['capture','bind'].includes(mode)||!file||!sha.test(expectedSha||'')||
    !/^[0-9]+$/.test(runId||'')||!/^[0-9]+$/.test(runAttempt||'')||
    execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()!==expectedSha)
    throw fail('ASSET_SOURCE_RECEIPT_IDENTITY_INVALID');
  const current={source_sha:expectedSha,run_id:runId,run_attempt:runAttempt,...await inventoryAssetSource('dist')};
  if(mode==='capture'){await writeFile(file,JSON.stringify(current),{flag:'wx',mode:0o600});return;}
  const before=JSON.parse(await readFile(file,'utf8'));
  const provenance=await observeProductionProvenance({accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.CLOUDFLARE_API_TOKEN});
  const proof=bindAssetSourceReceipt(before,current,provenance,{expectedSha,runId,runAttempt});
  await writeFile('companion-asset-source-receipt.json',JSON.stringify(proof),{flag:'wx',mode:0o600});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{await main();}catch(e){console.error(e?.code&&/^[A-Z0-9_]+$/.test(e.code)?e.code:'ASSET_SOURCE_RECEIPT_FAILED');process.exitCode=1;}
}
