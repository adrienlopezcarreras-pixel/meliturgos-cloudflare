// Publish one prepared local feature-branch batch; never publish main or release.
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const shaOk=s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s)&&!/^0+$/.test(s);
const allowed=b=>/^(feat|fix|docs|test|refactor|chore)\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(b)&&!b.includes('..')&&!b.endsWith('/');
const gitDefault=args=>execFileSync('git',args,{encoding:'utf8',timeout:120000,maxBuffer:16*1024*1024}).trim();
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
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  const args=process.argv.slice(2);
  if(args.length<2||args.length>3||(args.length===3&&args[2]!=='--apply'))throw Error('USAGE: publish-atomic-pr-batch.mjs <local-sha> <remote-sha> [--apply]');
  console.log(JSON.stringify(publishAtomicPrBatch({expectedHead:args[0],expectedRemote:args[1],apply:args[2]==='--apply'}),null,2));
 }catch(e){console.error('BATCH_NOT_PUBLISHED_OR_UNVERIFIED: '+e.message);process.exitCode=1;}
}
