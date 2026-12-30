import { WorkerEntrypoint } from 'cloudflare:workers';
import { createCompanionTeacherRelay } from './companion-teacher-relay.js';

// Public MCP access and the internal dispatch service use distinct Worker
// entrypoints. Expose only the default public resource and metadata; bind
// the named class privately to the independent Teacher. No public private-
// dispatch route and no access to the ordinary Companion capability bus.
const privateURL='https://companion-teacher.internal/v1/review/';
function relay(env,privateCaller){
  const authority=env.MEL_COMPANION_TEACHER_RELAY_AUTHORITY;
  const signer=env.MEL_COMPANION_TEACHER_RELAY_SIGNER;
  return createCompanionTeacherRelay({env,
    authorizePrivate:async({phase,identity,signal})=>{
      signal.throwIfAborted();if(!privateCaller||typeof authority?.authorizeTeacherPrivate!=='function')return false;
      const result=await authority.authorizeTeacherPrivate({phase,identity:identity??null});signal.throwIfAborted();return result===true;
    },
    getOperationalEpoch:async({signal})=>{
      signal.throwIfAborted();if(typeof authority?.getTeacherEpoch!=='function')return null;
      const epoch=await authority.getTeacherEpoch();signal.throwIfAborted();return epoch;
    },
    sign:async({bytes,identity,signal})=>{
      signal.throwIfAborted();if(typeof signer?.signTeacherAttestation!=='function')throw new Error('RELAY_SIGNER_UNAVAILABLE');
      const signature=await signer.signTeacherAttestation({bytes,request_id:identity});signal.throwIfAborted();return signature;
    }
  });
}
export default class CompanionTeacherMcpWorker extends WorkerEntrypoint {
  fetch(request){
    if(request.url.startsWith(privateURL))return new Response(null,{status:404});
    return relay(this.env,false).fetch(request);
  }
}
export class CompanionTeacherPrivateRelay extends WorkerEntrypoint {
  fetch(request){
    if(![privateURL+'dispatch',privateURL+'complete'].includes(request.url))return new Response(null,{status:404});
    return relay(this.env,true).fetch(request);
  }
}
