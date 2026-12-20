import {planSha256} from './atomic-dispatch.mjs';

// New command/session IDs, revisions, deadlines, model or token settings do
// not make the same unresolved prompt safe to submit again.
export async function aiIsolationKey(messages){
 if(!Array.isArray(messages)||!messages.length)return null;
 const input=messages.map(m=>[m?.role,m?.content]);
 return 'max2:inference-isolated:'+await planSha256(JSON.stringify(input));
}
