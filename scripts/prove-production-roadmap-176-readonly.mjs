// Exact-SHA, GET-only production roadmap audit. Never starts MAX or changes state.
// Keep the historical filename/artifact for callers; inventory comes from the current registry.
import {DEFAULT_BASE,deriveParallelProof} from './prove-production-capability-inventory-readonly.mjs';
import {createCompleteEvidenceLedger} from './roadmap-complete-evidence-ledger.mjs';
import {writeFile} from 'node:fs/promises';
import {ROADMAP_PROOF_SOURCES} from '../src/roadmap/roadmap-truth.js';
import {flattenRoadmap,ROADMAP_REGISTRY_REVISION} from '../src/roadmap/master-roadmap.js';
import process from 'node:process';
import {pathToFileURL} from 'node:url';

export function assessRoadmapResponse(body,expectedSha,{now=Date.now()}={}) {
  if(body?.ok!==true || !Array.isArray(body.phases) || body.truth?.available!==true)
    return {ok:false,code:'ROADMAP_PRODUCTION_TRUTH_UNAVAILABLE'};
  const rows=body.phases.flatMap(p=>Array.isArray(p?.items)?p.items:[]);
  const ids=rows.map(row=>row?.id);
  const registry=flattenRoadmap(), expectedIds=new Map(registry.map(row=>[row.id,row])), total=expectedIds.size;
  if(ids.length!==total||new Set(ids).size!==total ||body.truth.total!==total
      || ids.some(id=>!expectedIds.has(id)) || body.source?.revision!==ROADMAP_REGISTRY_REVISION)
    return {ok:false,code:'ROADMAP_PRODUCTION_INVENTORY_MISMATCH'};
  if(!/^[a-f0-9]{40}$/.test(expectedSha||'') || body.source.deployed_sha!==expectedSha ||
      (Object.hasOwn(body.truth,'deployed_sha') && body.truth.deployed_sha!==expectedSha))
    return {ok:false,code:'ROADMAP_PRODUCTION_EXACT_SHA_NOT_PROVEN'};
  for(const row of rows){
    const expected=expectedIds.get(row.id);
    if(row.status!==expected.status || !Array.isArray(row.depends_on) ||
        row.depends_on.length!==expected.depends_on.length ||
        !expected.depends_on.every(id=>row.depends_on.includes(id)))
      return {ok:false,code:'ROADMAP_PRODUCTION_INVENTORY_MISMATCH'};
  }
  const computed=Date.parse(body.truth.computed_at);
  if(!Number.isFinite(computed)||Math.abs(now-computed)>300000)
    return {ok:false,code:'ROADMAP_PRODUCTION_SNAPSHOT_STALE'};
  const allowed=new Set(['VERIFIED_LIVE','PARTIAL_LIVE','BROKEN','UNPROVEN','DECLARED']);
  const counts={VERIFIED_LIVE:0,PARTIAL_LIVE:0,BROKEN:0,UNPROVEN:0,DECLARED:0};
  const missing=[], failures=[];
  for(const id of ids){
    const result=body.truth.items?.[id];
    if(!result||!allowed.has(result.truth))return {ok:false,code:'ROADMAP_PRODUCTION_ITEM_TRUTH_INVALID'};
    if(result.truth==='VERIFIED_LIVE'){
      // The runtime's label alone is not an audit receipt. Every contributing
      // proof must identify an executed source with a successful event.
      if(!Array.isArray(result.proofs)||result.proofs.length===0 ||
        result.proofs.some(p=>!['capability','computer','max-delivery','registry'].includes(p?.kind)||
          typeof p.id!=='string'||!p.id.trim()||!(Number(p.ok)>0))){
        return {ok:false,code:'ROADMAP_PRODUCTION_VERIFIED_WITHOUT_RECEIPT'};
      }
      const delivery=result.proofs.length===1&&result.proofs[0].kind==='max-delivery';
      if(delivery){
        // Code that landed is not a live capability. A mapped objective still
        // has to show the runtime or PC receipt named in ROADMAP_PROOF_SOURCES.
        if(ROADMAP_PROOF_SOURCES[id])
          return {ok:false,code:'ROADMAP_PRODUCTION_RECEIPT_SOURCE_MISMATCH'};
        const receipt=result.proofs[0];
        if(!/^full-candidate-ci#[0-9]+$/.test(receipt.id) ||
          !/^[0-9a-f]{40}$/i.test(String(receipt.candidate_sha||'')) ||
          !String(receipt.job_id||'').trim())
          return {ok:false,code:'ROADMAP_PRODUCTION_RECEIPT_SOURCE_MISMATCH'};
      }else{
        const expected=ROADMAP_PROOF_SOURCES[id];
        const capabilities=[...(expected?.capabilities||[]),...(expected?.requiredCapabilities||[])];
        const expectedPairs=[...capabilities.map(key=>'capability:'+key),
          ...(expected?.computerActions||[]).map(key=>'computer:'+key),
          ...(expected?.registryProof?['registry:'+expected.registryProof]:[])];
        const observedPairs=result.proofs.map(p=>p.kind+':'+p.id);
        if(!expectedPairs.length || new Set(observedPairs).size!==observedPairs.length ||
          expectedPairs.length!==observedPairs.length ||
          expectedPairs.some(pair=>!observedPairs.includes(pair)))
          return {ok:false,code:'ROADMAP_PRODUCTION_RECEIPT_SOURCE_MISMATCH'};
      }
      const proofAt=Date.parse(result.last_proof_at);
      if(!Number.isFinite(proofAt))return {ok:false,code:'ROADMAP_PRODUCTION_RECEIPT_DATE_MISSING'};
      // A valid old receipt is historical context, not current live coverage.
      if(proofAt < now-7*86400000 || proofAt > now+300000)
        return {ok:false,code:'ROADMAP_PRODUCTION_RECEIPT_OUTSIDE_WINDOW'};
    }
    if(result.truth==='BROKEN' && Array.isArray(result.proofs)){
      const source=ROADMAP_PROOF_SOURCES[id];
      for(const p of result.proofs){
        const known=p?.kind==='computer'?source?.computerActions:p?.kind==='capability'?
          [...(source?.capabilities||[]),...(source?.requiredCapabilities||[])]:[];
        if(known?.includes(p?.id) && p.ko>0 && Number.isSafeInteger(p.last_ko) &&
            p.last_ko>computed-7*86400000 && p.last_ko<=computed && !(p.last_ok>p.last_ko))
          failures.push({id,source:p.id,last_ko:p.last_ko});
      }
    }
    counts[result.truth]++;
    if(result.truth!=='VERIFIED_LIVE')missing.push({id,status:result.truth});
  }
  if(Object.keys(body.truth.items).length!==total)return {ok:false,code:'ROADMAP_PRODUCTION_EXTRA_ITEM'};
  for(const key of Object.keys(counts)){
    if(body.truth.counts && body.truth.counts[key]!==counts[key])
      return {ok:false,code:'ROADMAP_PRODUCTION_COUNTS_MISMATCH'};
  }
  let summary;
  try { ({summary}=createCompleteEvidenceLedger(registry,ROADMAP_PROOF_SOURCES,body.truth)); }
  catch { return {ok:false,code:'ROADMAP_PRODUCTION_RECEIPT_SOURCE_MISMATCH'}; }
  return {ok:true,code:'ROADMAP_PRODUCTION_TRUTH_MEASURED',deployed_sha:expectedSha,
    computed_at:new Date(computed).toISOString(),failures,declared_complete:summary.declared_complete,
    declared_and_verified:summary.declared_and_verified,with_unverified_dependencies:summary.with_unverified_dependencies,
    registry_revision:ROADMAP_REGISTRY_REVISION,total,counts,verified_live:counts.VERIFIED_LIVE,
    coverage_percent:Math.round(counts.VERIFIED_LIVE*1000/total)/10,
    remaining:missing,production_truth_available:true,
    details_private:false,mutation_scope:'GET_ONLY'};
}
export async function measureRoadmapProduction({token,expectedSha,fetchImpl=fetch}={}){
  if(!token || !/^[0-9a-f]{40}$/.test(String(expectedSha||'')))
    return {ok:false,code:'ROADMAP_PRODUCTION_INPUT_INVALID'};
  const headers={'x-mel-release-smoke':'1','x-mel-parallel-proof':token,accept:'application/json'};
  async function get(path){
    const res=await fetchImpl(DEFAULT_BASE+path,{method:'GET',redirect:'error',headers,signal:AbortSignal.timeout(25000)});
    if(res.status!==200)throw Error('ROADMAP_GET_HTTP_'+res.status);
    return res.json();
  }
  const matches=x=>x?.ok===true && x.exact_deployment_identity_known===true &&
    String(x.deployed_sha).toLowerCase()===expectedSha;
  const mismatch={ok:false,code:'ROADMAP_PRODUCTION_EXACT_SHA_NOT_PROVEN'};
  let body;
  try{
    if(!matches(await get('/api/gen2/code/self-check')))return mismatch;
    body=await get('/api/v1/roadmap?snapshot=1');
    if(!matches(await get('/api/gen2/code/self-check')))return mismatch;
  }catch{return {ok:false,code:'ROADMAP_PRODUCTION_GET_FAILED'};}
  return assessRoadmapResponse(body,expectedSha);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const expectedSha=process.env.EXPECTED_SHA;
  const token=deriveParallelProof(process.env.PROOF_KEY_B64,expectedSha);
  const result=await measureRoadmapProduction({token,expectedSha});
  await writeFile('roadmap-production-176-proof.json',JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify({ok:result.ok,code:result.code,verified_live:result.verified_live,total:result.total}));
  if(!result.ok)process.exitCode=1;
 }catch{console.error('ROADMAP_PRODUCTION_PROBE_FAILED');process.exitCode=1;}
}
