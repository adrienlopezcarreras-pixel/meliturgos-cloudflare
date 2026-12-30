// Private worker account only. Never check out a tree, execute a test,
// fetch a remote or accept a path, Git argument or key from Companion.
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {mkdtemp,rm,realpath,lstat} from 'node:fs/promises';
import {join,dirname,isAbsolute,normalize} from 'node:path';
import {auditEditContract} from '../src/max3/audit-edit-contracts.js';
import {labGitId,validLabGitPayload,matchesEvidence,testTranscript} from '../src/max3/lab-git-contract.js';

const refuse=()=>{throw new Error('MAX3_LAB_GIT_REFUSED');};
const windows=process.platform==='win32';
const gitExe=windows?'C:\\Program Files\\Git\\cmd\\git.exe':'git';
const keygen=windows?'C:\\Program Files\\Git\\usr\\bin\\ssh-keygen.exe':'ssh-keygen';
const zeros='0'.repeat(40);
const repoFor=db=>join(dirname(db),'audit.git');
function runner(repo,index){
 const env={PATH:windows?'C:\\Program Files\\Git\\usr\\bin;C:\\Windows\\System32':process.env.PATH,
   SystemRoot:process.env.SystemRoot||'',TEMP:process.env.TEMP||'',TMP:process.env.TMP||'',
   GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',
   GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'',...(index?{GIT_INDEX_FILE:index}:{})};
 return (args,input='')=>new Promise((resolve,reject)=>{
   const child=execFile(gitExe,['--no-replace-objects','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',
    '-c','gpg.format=ssh','-c','gpg.ssh.program=ssh-keygen','-c','user.name=MEL MAX3','-c','user.email=max3@localhost',...args],
    {cwd:repo,env,windowsHide:true,timeout:5000,maxBuffer:2097152,encoding:'buffer'},
    (err,out)=>{if(err)return reject(new Error('MAX3_LAB_GIT_COMMAND_FAILED'));
      try{resolve(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(out).replace(/\n$/,''));}catch(e){reject(e);}});
   child.stdin.on('error',()=>{});child.stdin.end(input);
 });
}
export async function labSignerPin(databasePath){
 const repo=repoFor(databasePath),git=runner(repo);
 if(!isAbsolute(repo)||await realpath(repo)!==repo||!(await lstat(repo)).isDirectory()||
    await git(['rev-parse','--is-bare-repository'])!=='true')refuse();
 const pin=await git(['config','--local','--get-all','max3.signerFingerprint']);
 if(!/^SHA256:[A-Za-z0-9+/]{43}$/.test(pin))refuse();
 return pin;
}

export async function labCommit({databasePath,id,p,result,authorize,verifyOnly=false}){
 const saved=result?.outputs?.[0]?.commit_sha;
 if(!labGitId(id)||!await validLabGitPayload(p)||!matchesEvidence(result,id,p,verifyOnly?saved:undefined)||
    (verifyOnly&&!saved)||p.max3_signer_fingerprint!==await labSignerPin(databasePath))refuse();
 const repo=repoFor(databasePath),base=p.max3_base_sha,ref='refs/max3/'+id;
 const c=auditEditContract(p.max3_roadmap_id),tree=result.outputs[0].tree_sha;
 let dir;
 const git=runner(repo);
 const pending='refs/max3-pending/'+id;
 const readRef=async(name=ref)=>{
   const line=await git(['for-each-ref','--format=%(refname) %(objectname) %(symref)',name]);
   if(!line)return '';
   if(!line.startsWith(name+' ')||!line.endsWith(' ')||line.includes('\n'))refuse();
   return line.slice(name.length+1,-1);
 };
 const check=async()=>{
   if(await git(['config','--local','--get-all','remote.origin.url'])!=='https://github.com/'+p.repository+'.git'||
      await git(['rev-parse','--verify','refs/heads/'+p.branch])!==base||
      !verifyOnly&&(await authorize()!==true||Date.now()>=p.owner_inference_deadline_ms))refuse();
 };
 try{
   await check();
   const entry=await git(['ls-tree',base,'--',c.path]);
   const [,mode,originalOid]=/^(100644|100755) blob ([a-f0-9]{40})\t/.exec(entry)||[];
   if(!mode)refuse();
   const readBlob=async oid=>{
     const source=await git(['cat-file','blob',oid]);
     const size=Number(await git(['cat-file','-s',oid]));
     const text=source+(size===Buffer.byteLength(source)+1?'\n':'');
     if(Buffer.byteLength(text)!==size)refuse();
     return text;
   };
   const original=await readBlob(originalOid);
   if(original.split(c.before).length!==2)refuse();
   const changed=original.replace(c.before,()=>p.proposal.after);
   const blob=await git(['hash-object','--stdin'],changed);
   const testsPin=createHash('sha256').update(testTranscript(result.outputs[0])).digest('hex');
   const message=c.commitTitle+'\n\nMAX3-Command: '+id+'\nMAX3-Worker: '+p.max3_worker_sha+'\nMAX3-Tests-SHA256: '+testsPin;
   let sha=await readRef();
   const existing=!!sha;
   if(!existing&&verifyOnly)refuse();
   if(!existing)sha=await readRef(pending);
   if(sha===base)refuse(); // uncertain signing outcome: retain the lock for review
   if(!sha){
     // Only a new edit may create objects. A recovery or terminal check
     // must never repair missing evidence by writing it back to the repo.
     dir=await mkdtemp(join(dirname(databasePath),'audit-index-'));
     const stage=runner(repo,join(dir,'index'));
     if(await stage(['hash-object','-w','--stdin'],changed)!==blob)refuse();
     await stage(['read-tree',base]);
     await stage(['update-index','--cacheinfo',mode,blob,c.path]);
     if(await stage(['write-tree'])!==tree)refuse();
     const key=normalize(await git(['config','--local','--get-all','user.signingkey']));
     if(!isAbsolute(key)||/[\r\n\0]/.test(key)||await realpath(key)!==key||
        key.startsWith(repo+(windows?'\\':'/'))||!(await lstat(key)).isFile())refuse();
     const {stdout}=await promisify(execFile)(keygen,['-E','sha256','-lf',key],{
       cwd:repo,windowsHide:true,timeout:5000,env:{PATH:windows?'C:\\Windows\\System32':process.env.PATH,SystemRoot:process.env.SystemRoot||''}});
     if(/^[0-9]+ (SHA256:[A-Za-z0-9+/]{43}) /.exec(stdout)?.[1]!==p.max3_signer_fingerprint)refuse();
     await check();
     // Reserve once before invoking the signer. An interrupted or concurrent
     // invocation cannot sign again, even if the public result ref is absent.
     await git(['update-ref','--no-deref',pending,base,zeros]);
     await check();
     sha=await git(['commit-tree',tree,'-p',base,'-S'+key,'-m',message]);
     await git(['update-ref','--no-deref',pending,sha,base]);
   }
   if(!/^[a-f0-9]{40}$/.test(sha)||verifyOnly&&sha!==saved)refuse();
   const diff=await git(['diff-tree','--no-commit-id','--no-renames','--no-abbrev','--raw','-r',base,sha,'--']);
   if(diff!==':'+mode+' '+mode+' '+originalOid+' '+blob+' M\t'+c.path||await readBlob(blob)!==changed)refuse();
   await git(['verify-commit',sha]);
   const proof=await git(['show','--no-show-signature','-s','--format=%P%n%T%n%G?%n%GF%n%B',sha]);
   if(proof!==[base,tree,'G',p.max3_signer_fingerprint,message,''].join('\n'))refuse();
   await check();
   if(await readRef(pending)!==sha)refuse();
   if(!existing)await git(['update-ref','--no-deref',ref,sha,zeros]);
   if(await readRef()!==sha)refuse();
   await check();
   return {active_window:null,outputs:[{...result.outputs[0],commit_sha:sha,result_ref:ref,
     signature_verified:true,signer_fingerprint:p.max3_signer_fingerprint}]};
 }finally{if(dir)await rm(dir,{recursive:true,force:true});}
}
