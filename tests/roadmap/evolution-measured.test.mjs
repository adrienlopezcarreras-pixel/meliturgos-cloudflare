import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { CapabilityBus } from '../../src/capabilities/capability-bus.js';
import { registerEvolutionCapabilities } from '../../src/capabilities/evolution-capabilities.js';
import { initializeEvolutionStorage, listEvolutionItems, openEvolutionFromMeasuredGap, activeCompetenceVersion,
  changeEvolutionStatus, getEvolutionDashboard } from '../../src/roadmap/evolution-storage.js';

const gap={capability:'solar.spectrum',current_version:'1.0',next_version:'1.1',
  evidence:[{metric:'rendered_ratio',measured:0,expected:1}]};
const ctx={owner:'owner',permissions:['roadmap.write']};
const input={goal:'Photométrie spectrale orbitale',measured_gap:gap};

async function fixture(t) {
  const db=sqliteD1();
  t.after(()=>db.close());
  await initializeEvolutionStorage(db);
  const bus=new CapabilityBus();
  registerEvolutionCapabilities(bus,{db});
  return {db,bus};
}

test('absent measurements and meaningless identities do not open work',async t=>{
  const {db}=await fixture(t);
  for(const measured of [null,false,'',NaN,Infinity,'0',{},1]){
    await assert.rejects(openEvolutionFromMeasuredGap(db,'owner',{...gap,evidence:[{metric:'ratio',measured,expected:1}]}),/EVIDENCE_REQUIRED/);
  }
  for(const capability of ['---','',undefined,'bad name',{},'x'.repeat(161)]){
    await assert.rejects(openEvolutionFromMeasuredGap(db,'owner',{...gap,capability}),/CAPABILITY_REQUIRED/);
  }
  assert.equal((await listEvolutionItems(db,'owner')).length,0);
});

test('one committed proposal contains all facts even when the process stops immediately after INSERT',async t=>{
  const {db}=await fixture(t);
  let writes=0;
  const store={prepare(sql) {
    if(/^(UPDATE|INSERT|DELETE)/i.test(sql.trim()) && ++writes>1)throw Error('SECOND_WRITE_FORBIDDEN');
    return db.prepare(sql);
  }};
  const saved=await openEvolutionFromMeasuredGap(store,'owner',{...gap,evidence:[{...gap.evidence[0],raw:'discard-private-field'}]});
  assert.equal(saved.item.status,'PROPOSED');
  assert.equal(writes,1);
  const [item]=await listEvolutionItems(db,'owner');
  assert.equal(item.active_version,'1.0');
  assert.deepEqual(item.gap.evidence,gap.evidence);
  assert.equal(item.revision,1);
  assert.ok(!JSON.stringify(item).includes('discard-private-field'));
});

test('concurrent capture is owner-scoped, bounded and keeps capabilities with long common names distinct',async t=>{
  const {db}=await fixture(t);
  const prefix='long.capability.'+'m'.repeat(50);
  const calls=await Promise.all(Array.from({length:36},(_,i)=>openEvolutionFromMeasuredGap(db,'owner',
    {...gap,capability:prefix+(i%2?'.solar':'.lunar')})));
  assert.equal(calls.filter(r=>r.created).length,2);
  assert.equal(new Set(calls.map(r=>r.item?.id||r.duplicate_of)).size,2);
  assert.equal((await listEvolutionItems(db,'owner')).length,2);
  assert.equal((await openEvolutionFromMeasuredGap(db,'other',{...gap,capability:prefix+'.solar'})).created,true);
});

test('an unproven status cannot activate a proposed version and regression restores the previous one',async t=>{
  const {db}=await fixture(t);
  const first=await openEvolutionFromMeasuredGap(db,'owner',gap);
  const item=first.item;
  assert.equal(activeCompetenceVersion({...item,status:'DONE_VERIFIED'}),'1.0');
  let revision=1;
  for(const next of ['TRIAGED','APPROVED','IN_PROGRESS','IMPLEMENTED','TESTING']){
    revision=(await changeEvolutionStatus(db,'owner',item.id,revision,next)).revision;
  }
  await assert.rejects(changeEvolutionStatus(db,'owner',item.id,revision,'DONE_VERIFIED',{}),/MISSING_VERIFICATION/);
  const proof={sha:'e'.repeat(40),ci_passed:true,real_test_passed:true,environment:'candidate',reference:'fixture 1'};
  const done=await changeEvolutionStatus(db,'owner',item.id,revision,'DONE_VERIFIED',proof);
  const dashboard=await getEvolutionDashboard(db,'owner',{total:1,verified:1});
  assert.equal(dashboard.items[0].active_version,'1.1');
  await assert.rejects(changeEvolutionStatus(db,'owner',item.id,revision,'REGRESSED'),/CONFLICT/);
  await changeEvolutionStatus(db,'owner',item.id,done.revision,'REGRESSED');
  assert.equal((await listEvolutionItems(db,'owner'))[0].active_version,'1.0');
});

test('the existing capture capability keeps owner review, validates the measurement and refuses an existing operation',async t=>{
  const {db,bus}=await fixture(t);
  await assert.rejects(bus.execute('evolution.gap.capture',input,{...ctx,permissions:[]}),/PERMISSION_DENIED/);
  const result=await bus.execute('evolution.gap.capture',input,ctx);
  assert.equal(result.status,'PROPOSED_ONLY_NOT_APPROVED');
  assert.equal(result.item.status,'PROPOSED');
  assert.equal(result.item.gap.capability,gap.capability);
  assert.equal((await bus.execute('evolution.gap.capture',input,ctx)).duplicate_of,result.item.id);
  const known=await bus.execute('evolution.gap.capture',{...input,measured_gap:{...gap,capability:'evolution.review'}},ctx);
  assert.equal(known.created,false);
  await assert.rejects(bus.execute('evolution.gap.capture',{...input,measured_gap:{...gap,evidence:[]}},ctx),/INVALID_ITEMS_LENGTH/);
  assert.equal((await listEvolutionItems(db,'owner')).length,1);
});

test('reviewing a measured gap requires approval and only approved work reaches the supervised queue',async t=>{
  const {approvedEvolutionRoadmap}=await import('../../src/roadmap/evolution-autonomy-queue.js');
  const {db,bus}=await fixture(t);
  const {item}=await bus.execute('evolution.gap.capture',input,ctx);
  const queue=async()=>approvedEvolutionRoadmap(await listEvolutionItems(db,ctx.owner));
  assert.equal(item.gap.goal,input.goal);
  assert.deepEqual(await queue(),[]);
  const review={owner:ctx.owner,permissions:['roadmap.approve']};
  const first={id:item.id,next:'TRIAGED',expected_revision:1};
  await assert.rejects(bus.execute('evolution.review',first,review),/APPROVAL/);
  const approved={...review,approvedCapabilities:['evolution.review']};
  const triaged=await bus.execute('evolution.review',first,approved);
  assert.deepEqual(await queue(),[]);
  await bus.execute('evolution.review',{id:item.id,next:'APPROVED',expected_revision:triaged.revision},approved);
  assert.deepEqual((await queue()).map(j=>j.evolution_id),[item.id]);
  assert.equal((await listEvolutionItems(db,ctx.owner))[0].active_version,'1.0');
  await assert.rejects(bus.execute('evolution.review',{id:item.id,next:'DONE_VERIFIED',expected_revision:3},approved),/INVALID_ENUM/);
});

test('a later version is distinct from a replay and an ignored write cannot produce a receipt',async t=>{
  const {db}=await fixture(t);
  await openEvolutionFromMeasuredGap(db,'owner',gap);
  const upgrade=await openEvolutionFromMeasuredGap(db,'owner',{...gap,current_version:'1.1',next_version:'1.2'});
  assert.equal(upgrade.created,true);
  assert.equal((await listEvolutionItems(db,'owner')).length,2);
  await db.prepare("CREATE TRIGGER reject_insert BEFORE INSERT ON mel_evolution_items BEGIN SELECT RAISE(IGNORE); END").run();
  await assert.rejects(openEvolutionFromMeasuredGap(db,'second',gap),/STORAGE_WRITE_FAILED/);
  assert.deepEqual(await listEvolutionItems(db,'second'),[]);
});
