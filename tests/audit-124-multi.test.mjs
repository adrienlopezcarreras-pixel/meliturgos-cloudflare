import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet } from '../src/pages/full-interface-v2.js';

async function panel(fetcher){
  const html=await (await onRequestGet()).text();
  const start=html.indexOf('let multiPending=null;');
  const end=html.indexOf('async function loadChatGPTImportStatus',start);
  assert.ok(start>=0&&end>start);
  const elements={'#multiRun':{},'#multiN':{value:'4'},'#multiInput':{value:'Question'},'#multiTeacher':{value:'true'},'#multiOut':{}};
  new Function('qs','jfetch',html.slice(start,end))(id=>elements[id],fetcher);
  return {run:elements['#multiRun'].onclick,out:elements['#multiOut']};
}

test('U12 reports partial results, route identities and a pending review separately', async()=>{
  const best={provider:'A',model:'M',adapterId:'m1',text:'Choix'};
  const {run,out}=await panel(async(path,options)=>{
    assert.equal(path,'/api/gen2/augmentio/fanout');
    assert.deepEqual(JSON.parse(options.body),{input:'Question',maxCandidates:4,teacherReview:true});
    return {best,candidates:[best,{provider:'B',model:'N',text:'Autre'}],failures:2,teacherRequest:{requires_teacher_decision:true}};
  });
  await run();
  assert.match(out.textContent,/partielle.*2 réponse.*4 demandée.*2 échec/);
  assert.match(out.textContent,/Réponse retenue · A \/ M\nChoix/);
  assert.match(out.textContent,/B \/ N\nAutre/);
  assert.match(out.textContent,/Avis en attente/);
  assert.match(out.textContent,/Aucune synthèse/);
});
test('U12 aborts waiting and discards late results after a new request',async()=>{
  const late=Promise.withResolvers();
  let signal;
  const {run,out}=await panel(async(_,o)=>{
    if(signal)return {candidates:[{text:'Nouvelle'}]};
    signal=o.signal;return late.promise;
  });
  const first=run();await run();assert.equal(signal.aborted,true);
  await run();late.resolve({candidates:[{text:'Ancienne'}]});await first;
  assert.match(out.textContent,/Nouvelle/);assert.doesNotMatch(out.textContent,/Ancienne/);
});
test('U12 keeps a local-only refusal visible',async()=>{
  const {run,out}=await panel(async()=>{throw Error('LOCAL_ONLY_CLOUD_INFERENCE_DENIED')});
  await run();assert.match(out.textContent,/désactivée en mode local/);
});
