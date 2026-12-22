import {tryAcquireAutonomyRuntimeLease} from '../../src/evolution/autonomy-runtime-lease.js';
import assert from 'node:assert/strict';

export const interruptions={
 cpu:'SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED',
 deadline:'SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED',
 unclaimed:'COMPANION_SOVEREIGNTY_TIMEOUT',
 cancelled:'COMPANION_SOVEREIGNTY_CANCELLED',
 cancelledAfterRelease:'COMPANION_SOVEREIGNTY_CANCELLED',
 periodic:'COMPANION_PERIODIC_RECEIPT_EXPIRED',
 truncated:'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE'
};

export async function simulateCoderInterruption({db,rec,mode,attempt,original,lease}){
 const reason=interruptions[mode],expired=mode==='unclaimed'||mode==='periodic';
 const cancelled=reason==='COMPANION_SOVEREIGNTY_CANCELLED';
 const claim=expired||cancelled?null:original.created_at;
 const finish=expired||mode==='deadline'?rec.deadlineAt:original.finished_at;
 const change=(status,code,at,done,result=null)=>db.prepare(
  'UPDATE computer_commands SET status=?,error_code=?,claimed_at=?,finished_at=?,result_json=? WHERE id=?')
  .bind(status,code,at,done,result,rec.commandId).run();
 const real=Date.now;
 // Let the actual command reach its own deadline without touching its
 // sealed payload or trigger. Test files are isolated by node:test.
 Date.now=()=>Math.max(real(),finish+1);
 try{
  if(finish===rec.deadlineAt)assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:lease})).acquired,true);
  for(const params of [
   ['RUNNING',reason,claim,null],
   ['FAILED','OUTCOME_UNKNOWN',claim,finish],
   ['FAILED',reason,claim,finish,'{"outputs":[{"text":"partial"}]}'],
   ['FAILED',reason,claim,finish+120000],
   ['FAILED',reason,expired||cancelled?original.created_at:null,finish],
   ['FAILED',reason,claim,expired||mode==='deadline'?rec.deadlineAt-1:rec.deadlineAt],
   ...(expired||cancelled?[['FAILED',reason,null,finish,'null']]:[]),
   ...(cancelled?[['FAILED',reason,null,original.created_at-1],['FAILED',reason,null,finish,'{"outputs":[]}']]:[])
  ]){
   await change(...params);
   assert.equal(await attempt(),null,JSON.stringify(params));
  }
  await change('FAILED',reason,claim,finish,expired||cancelled?null:'{"outputs":[]}');
  return ()=>{Date.now=real;};
 }catch(e){Date.now=real;throw e;}
}
