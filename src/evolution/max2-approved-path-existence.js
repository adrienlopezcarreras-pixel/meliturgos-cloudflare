import {createGitHubCodeReader} from '../capabilities/github-code-capabilities.js';

// MAX2 only: use the canonical reader's path validation, but forbid its raw
// fallback for proof of absence. A 404 is admissible only on the pinned API.
export function createMax2ApprovedPathExists(options={}){
 const {fetchImpl=fetch,indexImports=false,...config}=options;
 const fail=code=>Object.assign(Error(code),{code});
 if(!/^[a-f0-9]{40}$/i.test(config.pinnedSha||''))throw fail('CODE_APPROVED_SNAPSHOT_PIN_REQUIRED');
 const reader=createGitHubCodeReader({...config,fetchImpl:async(url,init)=>{
  const target=new URL(url);
  if(target.origin!=='https://api.github.com')throw fail('CODE_APPROVED_PATH_UNAVAILABLE');
  if(init.redirect!=='manual')throw fail('CODE_APPROVED_PATH_UNAVAILABLE');
  return fetchImpl(url,init);
 }});
 // One promise per immutable inspection, never shared across Workers,
 // branches or bearer credentials. A cache miss still needs a pinned read.
 let index;
 return async path=>{
  if(indexImports===true){
   index??=reader.approvedImportIndex().catch(()=>null);
   if((await index)?.(path))return true;
  }
  // Import resolution needs existence only. A single pinned line still
  // verifies the source bytes and path, without requiring the whole module
  // to fit in the much smaller full-text inspection budget.
  try{await reader.read(path,{start_line:1,end_line:1});return true;}
  catch(error){
   if(error?.code!=='CODE_READ_FAILED'||error.status!==404)throw error;
   await reader.approvedSnapshot();
   return false;
  }
 };
}
