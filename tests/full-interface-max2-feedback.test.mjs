import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');

test('MAX2 cycle feedback follows a newer watchdog, preserves other actions and rejects older snapshots',async()=>{
  const {runInNewContext}=await import('node:vm');
  const start=source.indexOf('function autonomyCycleFeedback(');
  const end=source.indexOf('async function autonomyAction(',start);
  const desktop={},mobile={};
  const api=runInNewContext(source.slice(start,end)+'\n({autonomyCycleFeedback,rememberCycleFeedback,syncCycleFeedback})',
    {qs:selector=>selector==='#melFullFeedback'?desktop:mobile});
  const tick={advanced:true,max2:{kind:'LOCAL_TEACHER_STALE_ARCHIVED',code:'MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED'}};
  const at=n=>new Date(100000+n).toISOString();
  for(const node of [desktop,mobile]){
    node.textContent=api.autonomyCycleFeedback('Cycle MEL',tick);
    assert.match(node.textContent,/archiv/i);assert.doesNotMatch(node.textContent,/progression signalée/);
    api.rememberCycleFeedback(node,{progress_watchdog:{last_tick_at:at(1)}});
  }
  mobile.textContent='Sauvegarde en cours';
  const update=(n,code,status='BLOCKED')=>api.syncCycleFeedback({last_tick_at:at(n),last_block_reason:code,status});
  update(2,'MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED');
  assert.match(desktop.textContent,/MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED/);
  assert.doesNotMatch(desktop.textContent,/REINSPECTION/);
  assert.equal(mobile.textContent,'Sauvegarde en cours');
  update(1,'PREVIOUS');
  assert.match(desktop.textContent,/MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED/);
  update(3,'PRIVATE TEXT');
  assert.doesNotMatch(desktop.textContent,/PRIVATE|PLAN_COMMAND/);
  update(4,null,'ADVANCING');
  assert.match(desktop.textContent,/progression/i);
  update(5,null,'PAUSED');
  assert.match(desktop.textContent,/pause/i);
  assert.doesNotMatch(desktop.textContent,/progression/i);
});
