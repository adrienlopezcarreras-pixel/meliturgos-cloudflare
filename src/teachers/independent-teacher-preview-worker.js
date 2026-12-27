import { WorkerEntrypoint } from 'cloudflare:workers';
import { createIndependentTeacherPrivateEndpoint } from './independent-teacher-private-endpoint.js';

const URL='https://teacher.internal/v1/review';
// The Preview reviewer has no HTTP public surface, and offers only the async
// exchange. It cannot reach an independent signer through a public binding.
export default { fetch(){return new Response(null,{status:404});} };
export class IndependentTeacherPreview extends WorkerEntrypoint {
  fetch(request){
    if(!(request instanceof Request)||request.method!=='POST'||
       ![URL+'/dispatch',URL+'/complete'].includes(request.url))return new Response(null,{status:404});
    const phase=request.url===URL+'/dispatch'?'dispatch':'complete';
    const authority=this.env.MEL_INDEPENDENT_TEACHER_PREVIEW_AUTHORITY;
    const signer=this.env.MEL_INDEPENDENT_TEACHER_PREVIEW_SIGNER;
    if(typeof authority?.authorizeTeacherPrivate!=='function'||typeof authority?.getTeacherEpoch!=='function'||
      typeof signer?.signIndependentTeacherReceipt!=='function')return Response.json({error:'TEACHER_PREVIEW_UNAVAILABLE'},{status:503});
    return createIndependentTeacherPrivateEndpoint({env:this.env,
      authorize:async({identity,signal})=>{
        signal.throwIfAborted();const allowed=await authority.authorizeTeacherPrivate({phase,identity});
        signal.throwIfAborted();return allowed===true;
      },
      getAuthorizationEpoch:async({signal})=>{
        signal.throwIfAborted();const epoch=await authority.getTeacherEpoch();signal.throwIfAborted();return epoch;
      },
      sign:async({bytes,identity,signal})=>{
        signal.throwIfAborted();const signature=await signer.signIndependentTeacherReceipt({bytes,identity});
        signal.throwIfAborted();return signature;
      }
    }).fetch(request);
  }
}
