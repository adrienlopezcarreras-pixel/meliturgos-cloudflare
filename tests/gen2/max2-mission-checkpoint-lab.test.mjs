import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {initializeLabReservation,applyLabReservation} from '../../src/evolution/max2-reservation-d1-lab.js';
import {initializeMax2LabCheckpoint,readMax2LabCheckpoint,appendMax2LabProof} from '../../src/evolution/max2-mission-checkpoint-lab.js';
const now=Date.parse('2026-12-03T09:00:00Z'),day='2026-12-03',sha='a'.repeat(40),candidate='b'.repeat(40);
const dg=i=>i.toString(16).padStart(64,'0');
const plan={schema:'mel.max2.synthetic-mission/v1',jobId:'job-1',jobRevision:12,authorizedSha:sha,inputDigest:dg(1),steps:[
 {phase:'INSPECT',execution:'deterministic',requestDigest:dg(2),estimate:0},
 {phase:'PLAN',execution:'cloud',requestDigest:dg(3),estimate:20},
 {phase:'IMPLEMENT',execution:'cloud',requestDigest:dg(4),estimate:40},
 {phase:'QUALIFY',execution:'deterministic',requestDigest:dg(5),estimate:0}
]};
const identity=s=>({jobId:plan.jobId,jobRevision:plan.jobRevision,authorizedSha:sha,phase:s.phase,requestDigest:s.requestDigest});
const proofs=plan.steps.map((s,i)=>({schema:'mel.max2.synthetic-phase-proof/v1',...identity(s),inputDigest:i?dg(10+i-1):plan.inputDigest,outputDigest:dg(10+i),evidenceDigest:dg(20+i),passed:true,
 ...(i===2?{candidateSha:candidate,teacherApprovedPlanDigest:dg(11)}:{}),
 ...(i===3?{candidateSha:candidate,testedSha:candidate,councilApprovedSha:candidate,testsPassed:true,qualificationDigest:dg(30)}:{})}));
const expect=(x,k,c)=>{assert.equal(x.kind,k);if(c)assert.equal(x.code,c);};
const fixture=async(fn,cap=100)=>{const db=sqliteD1({maintenanceFence:true});try{expect(await initializeLabReservation(db,{now,cap}),'INITIALIZED');await fn(db);}finally{db.close();}};
const init=db=>initializeMax2LabCheckpoint(db,plan,{now});
const read=db=>readMax2LabCheckpoint(db);
const add=(db,i,proof=proofs[i])=>appendMax2LabProof(db,{expectedRevision:i,proof,now});
const req=i=>({...identity(plan.steps[i]),estimate:plan.steps[i].estimate,completionReserve:plan.steps.slice(i+1).reduce((n,s)=>n+s.estimate,0)});
const receipt=async(db,i,revision,cost)=>{const request=req(i);const apply=(type,rev,extra={})=>applyLabReservation(db,{type,ledgerDay:day,expectedRevision:rev,request,...extra},{now});const a=await apply('RESERVE',revision);expect(a,'COMMITTED');expect(await apply('START',revision+1),'COMMITTED');expect(await apply('SETTLE',revision+2,{key:a.key,actualCost:cost,evidenceDigest:proofs[i].evidenceDigest}),'COMMITTED');};
const wrapped=(db,alter)=>({prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE dev_bridge_state SET'))return stmt;return {bind(...args){stmt.bind(...args);return this;},async run(){return alter(stmt);}};}});
test('all four phases persist and replay after reopening adapter',()=>fixture(async db=>{expect(await init(db),'INITIALIZED');expect(await add(db,0),'COMMITTED');assert.equal((await read(db)).projection.phase,'PLAN');await receipt(db,1,0,15);expect(await add(db,1),'COMMITTED');assert.equal((await read(db)).projection.phase,'IMPLEMENT');await receipt(db,2,3,35);expect(await add(db,2),'COMMITTED');const last=await add(db,3);expect(last,'COMMITTED');assert.equal(last.projection.kind,'SYNTHETIC_MISSION_QUALIFIED');assert.equal((await read(db)).projection.actualNeurons,50);assert.equal((await read(db)).state.revision,4);}));
test('missing checkpoint does not initialize on append',()=>fixture(async db=>{expect(await add(db,0),'WAIT','CHECKPOINT_MISSING');expect(await read(db),'WAIT','CHECKPOINT_MISSING');}));
test('missing ledger refuses checkpoint creation',async()=>{const db=sqliteD1({maintenanceFence:true});try{expect(await init(db),'WAIT','CHECKPOINT_LEDGER_UNAVAILABLE');}finally{db.close();}});
test('initialization never replaces an existing plan',()=>fixture(async db=>{await init(db);await add(db,0);expect(await init(db),'OBSERVED');expect(await initializeMax2LabCheckpoint(db,{...plan,jobId:'another'},{now}),'WAIT','CHECKPOINT_PLAN_CONFLICT');assert.equal((await read(db)).state.revision,1);}));
test('invalid plan does not create checkpoint',()=>fixture(async db=>{expect(await initializeMax2LabCheckpoint(db,{...plan,steps:[]},{now}),'WAIT','MISSION_PLAN_INVALID');expect(await read(db),'WAIT','CHECKPOINT_MISSING');}));
test('cloud proof without settled receipt refused',()=>fixture(async db=>{await init(db);await add(db,0);expect(await add(db,1),'WAIT','SETTLED_RECEIPT_REQUIRED');assert.equal((await read(db)).state.revision,1);}));
test('stale revision and out-of-order proofs refused',()=>fixture(async db=>{await init(db);expect(await add(db,0,proofs[1]),'WAIT','PHASE_PROOF_INVALID');await add(db,0);expect(await add(db,0),'WAIT','CHECKPOINT_STALE');}));
test('identical proof replay does not add another phase',()=>fixture(async db=>{await init(db);await add(db,0);expect(await add(db,1,proofs[0]),'REPLAY');expect(await add(db,1,{...proofs[0],outputDigest:dg(99)}),'WAIT','CHECKPOINT_PROOF_CONFLICT');assert.equal((await read(db)).state.revision,1);}));
test('valid inspection persists even when budget cannot fund remaining phases',()=>fixture(async db=>{await init(db);expect(await add(db,0),'COMMITTED');assert.equal((await read(db)).projection.code,'COMPLETION_BUDGET_OR_SLOT_UNAVAILABLE');},59));
test('concurrent proof append has only one committed writer',()=>fixture(async db=>{await init(db);const rs=await Promise.all([add(db,0),add(db,0)]);assert.equal(rs.filter(x=>x.kind==='COMMITTED').length,1);assert.equal((await read(db)).state.revision,1);}));
test('changed ledger row between read and CAS blocks checkpoint append',()=>fixture(async db=>{await init(db);const race=wrapped(db,async stmt=>{await db.prepare('UPDATE dev_bridge_state SET last_seen=last_seen+1 WHERE bridge_id=?').bind('max2-lab:reservation-v1').run();return stmt.run();});expect(await add(race,0),'WAIT','CHECKPOINT_CAS_NOT_CONFIRMED');assert.equal((await read(db)).state.revision,0);}));
test('lost write acknowledgement recovers from durable prefix',()=>fixture(async db=>{await init(db);const lost=wrapped(db,async stmt=>{await stmt.run();throw Error('lost');});expect(await add(lost,0),'WAIT','CHECKPOINT_WRITE_UNCONFIRMED');assert.equal((await read(db)).state.revision,1);expect(await add(db,1,proofs[0]),'REPLAY');}));
test('corrupt stored proof checkpoint not replaced',()=>fixture(async db=>{await init(db);await db.prepare('UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id=?').bind('broken','max2-lab:mission-checkpoint-v1').run();expect(await read(db),'WAIT','CHECKPOINT_INVALID');expect(await init(db),'WAIT','CHECKPOINT_INVALID');}));
test('receipt corruption cannot be ignored even for previously saved prefix',()=>fixture(async db=>{await init(db);await add(db,0);await db.prepare('UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id=?').bind('broken','max2-lab:reservation-v1').run();expect(await read(db),'WAIT','CHECKPOINT_LEDGER_UNAVAILABLE');}));
