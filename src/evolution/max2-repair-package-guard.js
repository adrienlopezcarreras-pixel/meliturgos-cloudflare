// An archived rejected revision is evidence, not a prepared packet to replay.
// Compare code bytes independent of file order, test manifest, or reason text.
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {codeContractForRoadmapJob} from '../roadmap/roadmap-code-contracts.js';
const fail=code=>Object.assign(Error(code),{code,status:409});
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);

export async function assertMax2RepairPackageNovelty(job,files){
 const m=job?.result_json?.max2_repair_revision,archive=job?.result_json?.max2_repair_archive;
 if(!m&&!archive?.length)return true;
 const contract=codeContractForRoadmapJob(job);
 if(!m||!contract||!Array.isArray(archive)||!archive.length||archive.length!==m.attempt||archive.length>8)
  throw fail('MAX2_REPAIR_ARCHIVE_INVALID');
 const codeBytes=items=>{
  if(!Array.isArray(items)||items.some(f=>!f||typeof f.path!=='string'||typeof f.content!=='string')||
     new Set(items.map(f=>f.path)).size!==items.length)throw fail('MAX2_REPAIR_PACKAGE_BYTES_INVALID');
  const code=items.filter(f=>contract.code_paths.includes(f.path)).map(f=>({path:f.path,content:f.content}))
   .sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  if(!code.length)throw fail('MAX2_REPAIR_CODE_REQUIRED');
  return JSON.stringify(code);
 };
 const proposed=codeBytes(files);
 let prev=null;
 for(let i=0;i<archive.length;i++){
  const a=archive[i];
  if(a?.schema!=='mel.max2.repair-archive/v1'||a.attempt!==i+1||a.previousDigest!==prev||
     a.snapshot?.id!==job.id||!digest(a.archiveDigest)||await planSha256(JSON.stringify(a.snapshot))!==a.snapshotDigest||
     await planSha256(JSON.stringify({schema:a.schema,attempt:a.attempt,previousDigest:a.previousDigest,snapshotDigest:a.snapshotDigest}))!==a.archiveDigest)
   throw fail('MAX2_REPAIR_ARCHIVE_INVALID');
  if(codeBytes(a.snapshot.files_json)===proposed)throw fail('MAX2_REPAIR_REJECTED_CODE_REPLAY');
  prev=a.archiveDigest;
 }
 if(prev!==m.archiveDigest)throw fail('MAX2_REPAIR_ARCHIVE_INVALID');
 return true;
}
