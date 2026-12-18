import {createGitHubCodeReader} from '../capabilities/github-code-capabilities.js';

// MAX2 only: use the canonical reader's path validation, but forbid its raw
// fallback for proof of absence. A 404 is admissible only on the pinned API.
export function createMax2ApprovedPathExists(options={}){
 const {fetchImpl=fetch,...config}=options;
 const fail=code=>Object.assign(Error(code),{code});
 if(!/^[a-f0-9]{40}$/i.test(config.pinnedSha||''))throw fail('CODE_APPROVED_SNAPSHOT_PIN_REQUIRED');
 const reader=createGitHubCodeReader({...config,fetchImpl:async(url,init)=>{
  const target=new URL(url);
  if(target.origin!=='https://api.github.com')throw fail('CODE_APPROVED_PATH_UNAVAILABLE');
  return fetchImpl(url,{...init,redirect:'error'});
 }});
 return async path=>{
  try{await reader.read(path);return true;}
  catch(error){
   if(error?.code!=='CODE_READ_FAILED'||error.status!==404)throw error;
   await reader.approvedSnapshot();
   return false;
  }
 };
}
