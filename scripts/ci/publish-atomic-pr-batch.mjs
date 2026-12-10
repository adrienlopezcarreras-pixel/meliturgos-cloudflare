// Publish one prepared local feature-branch batch; never publish main or release.
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const shaOk=s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s)&&!/^0+$/.test(s);
const allowed=b=>/^(feat|fix|docs|test|refactor|chore)\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(b)&&!b.includes('..')&&!b.endsWith('/');
const gitDefault=args=>{
 const output=execFileSync('git',args,{encoding:'utf8',timeout:120000,maxBuffer:16*1024*1024});
 // Preserve whitespace in NUL-delimited paths.
 return args.includes('-z')?output:output.trim();
};
export function publishAtomicPrBatch({expectedHead,expectedRemote,apply=false,git=gitDefault}={}){
 if(!shaOk(expectedHead)||!shaOk(expectedRemote)||typeof apply!=='boolean')throw Error('EXACT_SHA_REQUIRED');
 const branch=git(['symbolic-ref','--quiet','--short','HEAD']);
 if(!allowed(branch))throw Error('FEATURE_BRANCH_REQUIRED');
 const ref='refs/heads/'+branch;
 git(['check-ref-format',ref]);
 if(git(['rev-parse','HEAD'])!==expectedHead)throw Error('LOCAL_HEAD_CHANGED');
 if(git(['status','--porcelain','--untracked-files=normal']))throw Error('WORKTREE_NOT_CLEAN');
 const readRemote=()=>{const rows=git(['ls-remote','--refs','origin',ref]).split('\n').filter(Boolean);if(rows.length!==1)throw Error('REMOTE_REF_UNVERIFIED');const [sha,name]=rows[0].split(/\s+/);if(name!==ref||!shaOk(sha))throw Error('REMOTE_REF_UNVERIFIED');return sha;};
 const remote=readRemote();
 if(remote!==expectedRemote)throw Error('REMOTE_HEAD_CHANGED');
 if(remote===expectedHead)return {status:'UNCHANGED_SHA',branch,head:expectedHead,pushed:false};
 git(['merge-base','--is-ancestor',remote,expectedHead]);
 const tree=git(['rev-parse',expectedHead+'^{tree}']);
 const remoteTree=git(['rev-parse',remote+'^{tree}']);
 if(!shaOk(tree)||!shaOk(remoteTree))throw Error('TREE_UNVERIFIED');
 if(tree===remoteTree)return {status:'UNCHANGED_TREE',branch,head:expectedHead,pushed:false};
 const count=Number(git(['rev-list','--count',remote+'..'+expectedHead]));
 if(!Number.isSafeInteger(count)||count<1)throw Error('INVALID_BATCH_COUNT');
 const files=git(['diff','--name-only','--no-renames','-z',remote,expectedHead,'--']).split('\0').filter(Boolean);
 if(!files.length)throw Error('EMPTY_BATCH');
 const result={status:'READY',branch,head:expectedHead,remote,tree,commits:count,files,pushed:false};
 if(!apply)return result;
 if(git(['rev-parse','HEAD'])!==expectedHead||git(['symbolic-ref','--quiet','--short','HEAD'])!==branch||git(['status','--porcelain','--untracked-files=normal'])||readRemote()!==remote)throw Error('BATCH_CHANGED_BEFORE_PUSH');
 // A single normal ref update. Git rejects non-fast-forward races; no retry.
 git(['push','--porcelain','origin',expectedHead+':'+ref]);
 if(readRemote()!==expectedHead)throw Error('PUSH_RESULT_NOT_EXACT_DO_NOT_RETRY');
 return {...result,status:'PUBLISHED',pushed:true};
}
// Advisory preflight: detect exact path collisions before uploading a PR.
// No fetch, merge, checkout, publication, or claim of semantic compatibility.
export function planConcurrentBatch({base,upstream,head,git=gitDefault}={}){
 if(![base,upstream,head].every(shaOk))throw Error('EXACT_PREFLIGHT_SHA_REQUIRED');
 for(const id of [base,upstream,head])if(git(['rev-parse',id+'^{commit}'])!==id)throw Error('PREFLIGHT_COMMIT_UNVERIFIED');
 git(['merge-base','--is-ancestor',base,upstream]);
 git(['merge-base','--is-ancestor',base,head]);
 // Multiple possible merge bases are ambiguous; never silently choose one.
 if(git(['merge-base','--all',upstream,head])!==base)throw Error('PREFLIGHT_BASE_NOT_EXACT');
 const changed=target=>new Set(git(['diff','--name-only','--no-renames','-z',base,target,'--']).split('\0').filter(Boolean));
 const upstreamFiles=changed(upstream),batchFiles=changed(head),overlap=[];
 for(const local of batchFiles)for(const remote of upstreamFiles){
  // Include file/directory conflicts and both sides of renames (no-renames).
  if(local===remote||local.startsWith(remote+'/')||remote.startsWith(local+'/'))overlap.push({batch:local,upstream:remote});
 }
 overlap.sort((a,b)=>a.batch.localeCompare(b.batch)||a.upstream.localeCompare(b.upstream));
 return {status:overlap.length?'PATH_OVERLAP':'NO_PATH_OVERLAP',base,upstream,head,batch_files:batchFiles.size,upstream_files:upstreamFiles.size,overlap,merge_verified:false,tests_verified:false,pushed:false};
}
// Signed input preservation is NOT a qualification or a development PR.
// Inspect exact committed bytes; do not read a mutable worktree copy.
const evidencePath='dist/MEL-Computer-Companion.ps1';
export function planPinnedSignedInput({commit,parent,blob,sha256,git=gitDefault,readBlob=id=>execFileSync('git',['cat-file','blob',id],{timeout:120000,maxBuffer:16*1024*1024})}={}){
 if(![commit,parent,blob].every(shaOk)||typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256))throw Error('EXACT_EVIDENCE_IDENTITY_REQUIRED');
 if(git(['rev-parse',commit+'^{commit}'])!==commit||git(['show','-s','--format=%P',commit])!==parent)throw Error('EVIDENCE_PARENT_MISMATCH');
 if(git(['diff','--name-status','--no-renames','-z',parent,commit,'--'])!=='M\0'+evidencePath+'\0')throw Error('EVIDENCE_SCOPE_MISMATCH');
 if(git(['rev-parse',commit+':'+evidencePath])!==blob)throw Error('EVIDENCE_BLOB_MISMATCH');
 if(!/^100644 blob [a-f0-9]{40}\t/.test(git(['ls-tree',commit,'--',evidencePath])))throw Error('EVIDENCE_FILE_TYPE_MISMATCH');
 const bytes=readBlob(blob);
 if(!Buffer.isBuffer(bytes)||!bytes.length)throw Error('EVIDENCE_BYTES_UNAVAILABLE');
 const observed=createHash('sha256').update(bytes).digest('hex');
 if(observed!==sha256)throw Error('EVIDENCE_DIGEST_MISMATCH');
 const branch='archive/companion-signed-input/'+commit;
 git(['check-ref-format','refs/heads/'+branch]);
 return {status:'PINNED_INPUT_PLAN',branch,commit,parent,path:evidencePath,blob,sha256:observed,bytes:bytes.length,publish_ref_only:true,open_pr:false,authenticode_verified:false,release_qualified:false,pushed:false};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  const args=process.argv.slice(2);
  if(args[0]==='--plan-overlap'){
   if(args.length!==4)throw Error('USAGE: publish-atomic-pr-batch.mjs --plan-overlap <base> <upstream> <head>');
   console.log(JSON.stringify(planConcurrentBatch({base:args[1],upstream:args[2],head:args[3]}),null,2));
  }else if(args[0]==='--plan-signed-input'){
   if(args.length!==5)throw Error('USAGE: publish-atomic-pr-batch.mjs --plan-signed-input <commit> <parent> <blob> <sha256>');
   console.log(JSON.stringify(planPinnedSignedInput({commit:args[1],parent:args[2],blob:args[3],sha256:args[4]}),null,2));
  }else{
   if(args.length<2||args.length>3||(args.length===3&&args[2]!=='--apply'))throw Error('USAGE: publish-atomic-pr-batch.mjs <local-sha> <remote-sha> [--apply]');
   console.log(JSON.stringify(publishAtomicPrBatch({expectedHead:args[0],expectedRemote:args[1],apply:args[2]==='--apply'}),null,2));
  }
 }catch(e){console.error('BATCH_NOT_PUBLISHED_OR_UNVERIFIED: '+e.message);process.exitCode=1;}
}
